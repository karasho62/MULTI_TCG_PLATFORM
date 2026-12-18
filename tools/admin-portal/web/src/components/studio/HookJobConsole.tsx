import { memo } from "react";
import type { JobRecord } from "../../../../server/studio-types.js";
import { useJobStream } from "../../useJobStream.js";

type Props = {
  job: JobRecord;
  cancelingHook: boolean;
  onCancelHook: () => void;
  onDone: (done: {
    jobId: string;
    status: JobRecord["status"];
    exitCode: number;
  }) => void;
  onError: (err: Error) => void;
};

/**
 * Isolated SSE job stream console for pack fetch / art-extract hooks so
 * high-frequency stdout/stderr chunks never re-render the card catalog.
 */
export const HookJobConsole = memo(function HookJobConsole({
  job,
  cancelingHook,
  onCancelHook,
  onDone,
  onError,
}: Props) {
  const {
    output,
    status,
    reconnectingAttempt,
    streamError,
    isAtBottom,
    announcement,
    scrollRef,
    handleScroll,
    jumpToLatest,
    reconnect,
  } = useJobStream({
    job,
    onDone,
    onError,
  });

  const displayStatus = status ?? job.status;

  return (
    <div className="stack" style={{ gap: 4 }}>
      <div className="row-between" style={{ fontSize: 11.5 }}>
        <div className="row" style={{ gap: 6 }}>
          <h4 style={{ margin: 0, fontSize: 12 }}>{job.label}</h4>
          <span className="mono">{displayStatus}</span>
          {reconnectingAttempt > 0 && (
            <span className="pill warn">
              Reconnecting ({reconnectingAttempt}/3)...
            </span>
          )}
          {streamError && (
            <button type="button" className="sm" onClick={reconnect}>
              Reconnect
            </button>
          )}
          {!isAtBottom && output && (
            <button
              type="button"
              className="sm ghost"
              onClick={() => {
                jumpToLatest();
                scrollRef.current?.focus();
              }}
            >
              Latest
            </button>
          )}
        </div>
        {displayStatus === "running" && (
          <button
            type="button"
            className="sm danger"
            aria-disabled={cancelingHook}
            onClick={() => {
              if (cancelingHook) return;
              onCancelHook();
              scrollRef.current?.focus();
            }}
          >
            {cancelingHook ? "Cancelling..." : "Cancel Hook"}
          </button>
        )}
      </div>
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {announcement}
      </div>
      <div
        className="console"
        ref={scrollRef}
        onScroll={handleScroll}
        style={{ maxHeight: 80 }}
        role="log"
        tabIndex={output ? 0 : -1}
        aria-label="Hook Job Output"
        aria-live="off"
        aria-busy={displayStatus === "running"}
      >
        {output}
      </div>
    </div>
  );
});
