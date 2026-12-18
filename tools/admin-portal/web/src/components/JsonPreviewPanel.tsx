import {
  memo,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useI18n } from "../i18n.js";

const PREVIEW_CHUNK_CHARS = 16_000;
const LARGE_JSON_WARN_BYTES = 512 * 1024;
const MAX_HIGHLIGHT_SPANS = 200;

type Props = {
  data: unknown;
  label: string;
  emptyText?: string;
  defaultCollapsed?: boolean;
};

function findMatchIndices(
  haystackLower: string,
  needleLower: string,
): number[] {
  if (!needleLower) return [];
  const out: number[] = [];
  let pos = 0;
  while (pos <= haystackLower.length - needleLower.length) {
    const found = haystackLower.indexOf(needleLower, pos);
    if (found < 0) break;
    out.push(found);
    pos = found + needleLower.length;
  }
  return out;
}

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
  const [clipboardError, setClipboardError] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const copyTimerRef = useRef<number | null>(null);

  const formatted = useMemo(() => {
    if (data === null || data === undefined) return "";
    return JSON.stringify(data, null, 2);
  }, [data]);

  const lowerFormatted = useMemo(() => formatted.toLowerCase(), [formatted]);
  const needleLower = searchQuery.trim().toLowerCase();
  const matches = useMemo(
    () => findMatchIndices(lowerFormatted, needleLower),
    [lowerFormatted, needleLower],
  );
  const safeMatchIdx =
    matches.length > 0 ? Math.min(activeMatchIdx, matches.length - 1) : 0;

  const summary = useMemo(() => summarizeJson(data), [data]);

  useEffect(() => {
    setCharLimit(PREVIEW_CHUNK_CHARS);
    setCollapsed(defaultCollapsed);
    setSearchQuery("");
    setActiveMatchIdx(0);
    setClipboardError(false);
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

  const goToMatch = (nextIdx: number) => {
    if (matches.length === 0) return;
    const wrapped =
      ((nextIdx % matches.length) + matches.length) % matches.length;
    setActiveMatchIdx(wrapped);
    const matchEnd = matches[wrapped]! + needleLower.length;
    if (matchEnd > charLimit) {
      setCharLimit(Math.min(totalChars, matchEnd + 512));
    }
  };

  const renderedVisible = (() => {
    if (!needleLower || matches.length === 0) return visibleText;
    const nodes: ReactNode[] = [];
    let cursor = 0;
    let renderedMarks = 0;
    for (let i = 0; i < matches.length; i++) {
      const start = matches[i]!;
      const end = start + needleLower.length;
      if (start >= visibleText.length) break;
      if (renderedMarks >= MAX_HIGHLIGHT_SPANS) break;
      if (start > cursor) nodes.push(visibleText.slice(cursor, start));
      const clippedEnd = Math.min(end, visibleText.length);
      nodes.push(
        <mark
          key={start}
          className={`json-match ${i === safeMatchIdx ? "active" : ""}`}
        >
          {visibleText.slice(start, clippedEnd)}
        </mark>,
      );
      cursor = clippedEnd;
      renderedMarks++;
    }
    if (cursor < visibleText.length) nodes.push(visibleText.slice(cursor));
    return nodes;
  })();

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(formatted);
      setClipboardError(false);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setCopied(false);
      setClipboardError(true);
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
          {!collapsed && (
            <>
              <input
                type="search"
                aria-label={t("common.json.search_aria")}
                placeholder={t("common.json.search_placeholder")}
                value={searchQuery}
                style={{ width: "min(180px, 100%)", padding: "4px 8px" }}
                onChange={(e) => {
                  const val = e.target.value;
                  setSearchQuery(val);
                  setActiveMatchIdx(0);
                  const nextNeedle = val.trim().toLowerCase();
                  if (nextNeedle) {
                    const firstPos = lowerFormatted.indexOf(nextNeedle);
                    if (
                      firstPos >= 0 &&
                      firstPos + nextNeedle.length > charLimit
                    ) {
                      setCharLimit(
                        Math.min(
                          totalChars,
                          firstPos + nextNeedle.length + 512,
                        ),
                      );
                    }
                  }
                }}
                onKeyDown={(e) => {
                  if (
                    e.nativeEvent.isComposing ||
                    e.keyCode === 229 ||
                    e.key === "Process"
                  ) {
                    return;
                  }
                  if (e.key === "Escape" && searchQuery) {
                    e.preventDefault();
                    e.stopPropagation();
                    setSearchQuery("");
                    setActiveMatchIdx(0);
                  } else if (e.key === "Enter" && matches.length > 0) {
                    e.preventDefault();
                    goToMatch(e.shiftKey ? safeMatchIdx - 1 : safeMatchIdx + 1);
                  }
                }}
              />
              {needleLower && (
                <>
                  <button
                    type="button"
                    className="sm"
                    disabled={matches.length === 0}
                    onClick={() => goToMatch(safeMatchIdx - 1)}
                  >
                    {t("common.json.prev_match")}
                  </button>
                  <button
                    type="button"
                    className="sm"
                    disabled={matches.length === 0}
                    onClick={() => goToMatch(safeMatchIdx + 1)}
                  >
                    {t("common.json.next_match")}
                  </button>
                  <span
                    className="muted mono"
                    role="status"
                    aria-live="polite"
                    style={{ fontSize: 11.5 }}
                  >
                    {matches.length > 0
                      ? t("common.json.match_count", {
                          current: safeMatchIdx + 1,
                          total: matches.length,
                        })
                      : t("common.json.no_matches")}
                  </span>
                </>
              )}
            </>
          )}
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
          {clipboardError && (
            <span
              className="muted"
              role="status"
              aria-live="polite"
              style={{ fontSize: 11.5, color: "var(--err)" }}
            >
              {t("common.clipboard_unavailable")}
            </span>
          )}
        </div>
      </div>

      {!collapsed && (
        <div className="console" role="region" tabIndex={0} aria-label={label}>
          {renderedVisible}
          {isTruncated &&
            `\n... [truncated ${((totalChars - charLimit) / 1024).toFixed(1)} KB remaining — click +16 KB or Show Full JSON]`}
        </div>
      )}
    </div>
  );
});
