import { useEffect, useRef, useState, type RefObject } from "react";
import type { JobRecord } from "../../../server/studio-types.js";
import { useI18n } from "../i18n.js";

type Props = {
  displayStatus: JobRecord["status"] | null;
  cancelingJob: boolean;
  canCancel: boolean;
  reconnectingAttempt: number;
  streamError: string | null;
  isAtBottom: boolean;
  isTruncated?: boolean;
  output: string;
  scrollRef: RefObject<HTMLDivElement | null>;
  cancelLabel?: string;
  onCancelJob: () => void;
  onReconnect: () => void;
  onJumpToLatest: () => void;
  onClipboardError?: (msg: string) => void;
  onAnnounce?: (msg: string) => void;
};

/**
 * Shared accessible control bar for SSE job consoles (`DoctorTab`, `PacksTab`,
 * `HookJobConsole`) with Cancel/Reconnect focus restoration and Copy Log.
 */
export function StreamConsoleHeader({
  displayStatus,
  cancelingJob,
  canCancel,
  reconnectingAttempt,
  streamError,
  isAtBottom,
  isTruncated = false,
  output,
  scrollRef,
  cancelLabel,
  onCancelJob,
  onReconnect,
  onJumpToLatest,
  onClipboardError,
  onAnnounce,
}: Props) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const handleCopyLog = async () => {
    if (!output) return;
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard unavailable");
      }
      await navigator.clipboard.writeText(output);
      if (!mountedRef.current) return;
      setCopied(true);
      onAnnounce?.(
        isTruncated
          ? t("common.stream.copied_log_truncated")
          : t("common.stream.copied_log"),
      );
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        if (mountedRef.current) setCopied(false);
      }, 1500);
    } catch {
      if (mountedRef.current) {
        onClipboardError?.(t("common.clipboard_unavailable"));
      }
    }
  };

  return (
    <div className="row" style={{ gap: 6 }}>
      {canCancel && displayStatus === "running" && (
        <button
          type="button"
          className="sm danger"
          aria-disabled={cancelingJob}
          onClick={() => {
            if (cancelingJob) return;
            onCancelJob();
            scrollRef.current?.focus();
          }}
        >
          {cancelingJob
            ? t("common.canceling")
            : (cancelLabel ?? t("common.cancel_job"))}
        </button>
      )}
      {reconnectingAttempt > 0 && (
        <span className="pill warn">
          {t("common.stream.reconnecting", { attempt: reconnectingAttempt })}
        </span>
      )}
      {streamError && (
        <button
          type="button"
          className="sm"
          onClick={() => {
            onReconnect();
            scrollRef.current?.focus();
          }}
        >
          {t("common.stream.reconnect")}
        </button>
      )}
      {!isAtBottom && output && (
        <button
          type="button"
          className="sm ghost"
          onClick={() => {
            onJumpToLatest();
            scrollRef.current?.focus();
          }}
        >
          {t("common.stream.jump_latest")}
        </button>
      )}
      {output && (
        <button
          type="button"
          className="sm ghost"
          aria-label={t("common.stream.copy_log")}
          onClick={() => void handleCopyLog()}
        >
          {copied ? t("common.copied") : t("common.stream.copy_log")}
        </button>
      )}
    </div>
  );
}
