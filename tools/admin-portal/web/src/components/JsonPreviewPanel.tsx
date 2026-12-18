import { memo, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n.js";

const PREVIEW_CHUNK_CHARS = 16_000;
const LARGE_JSON_WARN_BYTES = 512 * 1024;

type Props = {
  data: unknown;
  label: string;
  emptyText?: string;
  defaultCollapsed?: boolean;
};

function summarizeJson(data: unknown): string[] {
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    return [];
  }
  const obj = data as Record<string, unknown>;
  const parts: string[] = [];
  if (typeof obj.packId === "string") parts.push(`pack: ${obj.packId}`);
  if (typeof obj.replayId === "string") parts.push(`replay: ${obj.replayId}`);
  if (typeof obj.roomCode === "string") parts.push(`room: ${obj.roomCode}`);
  if (typeof obj.seriesCode === "string")
    parts.push(`series: ${obj.seriesCode}`);
  if (Array.isArray(obj.actions)) parts.push(`actions: ${obj.actions.length}`);
  if (
    obj.catalog &&
    typeof obj.catalog === "object" &&
    !Array.isArray(obj.catalog)
  ) {
    const cards = (obj.catalog as Record<string, unknown>).cards;
    if (Array.isArray(cards)) parts.push(`cards: ${cards.length}`);
  }
  return parts;
}

/**
 * Renders large JSON payloads incrementally (`16,000`-char slices) so multi-MB
 * packs or replays never lock the browser main thread on render.
 */
export const JsonPreviewPanel = memo(function JsonPreviewPanel({
  data,
  label,
  emptyText,
  defaultCollapsed = false,
}: Props) {
  const { t } = useI18n();
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const [charLimit, setCharLimit] = useState(PREVIEW_CHUNK_CHARS);
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  const formatted = useMemo(() => {
    if (data === null || data === undefined) return "";
    return JSON.stringify(data, null, 2);
  }, [data]);

  const summary = useMemo(() => summarizeJson(data), [data]);

  useEffect(() => {
    setCharLimit(PREVIEW_CHUNK_CHARS);
    setCollapsed(defaultCollapsed);
  }, [data, defaultCollapsed]);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  if (data === null || data === undefined) {
    return emptyText ? (
      <div className="console" role="region" aria-label={label}>
        {emptyText}
      </div>
    ) : null;
  }

  const totalChars = formatted.length;
  const isTruncated = charLimit < totalChars;
  const isLarge = totalChars > LARGE_JSON_WARN_BYTES;
  const visibleText = isTruncated ? formatted.slice(0, charLimit) : formatted;
  const kbLabel = `${(totalChars / 1024).toFixed(1)} KB`;

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formatted);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard permission denied */
    }
  };

  return (
    <div className="stack" style={{ gap: 6 }}>
      <div className="row-between" style={{ fontSize: 12 }}>
        <div className="row" style={{ gap: 6 }}>
          <button
            type="button"
            className="sm"
            aria-expanded={!collapsed}
            onClick={() => setCollapsed((c) => !c)}
          >
            {collapsed ? t("common.json.expand") : t("common.json.collapse")}{" "}
            {label}
          </button>
          <span className="pill">{kbLabel}</span>
          {summary.map((item) => (
            <span key={item} className="pill mono">
              {item}
            </span>
          ))}
        </div>
        <div className="row" style={{ gap: 6 }}>
          {!collapsed && isTruncated && (
            <>
              <button
                type="button"
                className="sm"
                onClick={() =>
                  setCharLimit((n) =>
                    Math.min(totalChars, n + PREVIEW_CHUNK_CHARS),
                  )
                }
              >
                {t("common.json.show_more")}
              </button>
              <button
                type="button"
                className="sm"
                onClick={() => setCharLimit(totalChars)}
              >
                {t("common.json.show_full")}
                {isLarge ? ` (${kbLabel})` : ""}
              </button>
            </>
          )}
          <button
            type="button"
            className="sm"
            onClick={() => void handleCopy()}
          >
            {copied ? t("common.copied") : `${t("common.copy")} JSON`}
          </button>
        </div>
      </div>

      {!collapsed && (
        <div className="console" role="region" tabIndex={0} aria-label={label}>
          {visibleText}
          {isTruncated &&
            `\n... [truncated ${((totalChars - charLimit) / 1024).toFixed(1)} KB remaining — click +16 KB or Show Full JSON]`}
        </div>
      )}
    </div>
  );
});
