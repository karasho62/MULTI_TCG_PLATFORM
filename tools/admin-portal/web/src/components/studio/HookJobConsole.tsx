import { memo, useState } from "react";
import type { JobRecord } from "../../../../server/studio-types.js";
import { useI18n } from "../../i18n.js";
import { useJobStream } from "../../useJobStream.js";
import { StreamConsoleHeader } from "../StreamConsoleHeader.js";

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
    isTruncated,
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

  const { t } = useI18n();
  const [localNotice, setLocalNotice] = useState("");
  const displayStatus = status ?? job.status;

  return (
    <div className="stack" style={{ gap: 4 }}>
      <div className="row-between" style={{ fontSize: 11.5 }}>
        <div className="row" style={{ gap: 6 }}>
          <h4 style={{ margin: 0, fontSize: 12 }}>{job.label}</h4>
          <span className="mono">{displayStatus}</span>
        </div>
        <StreamConsoleHeader
          displayStatus={displayStatus}
          cancelingJob={cancelingHook}
          canCancel
          reconnectingAttempt={reconnectingAttempt}
          streamError={streamError}
          isAtBottom={isAtBottom}
          isTruncated={isTruncated}
          output={output}
          scrollRef={scrollRef}
          cancelLabel={t("studio.hook.cancel_btn")}
          onCancelJob={onCancelHook}
          onReconnect={reconnect}
          onJumpToLatest={jumpToLatest}
          onClipboardError={(msg) => setLocalNotice(msg)}
          onAnnounce={(msg) => setLocalNotice(msg)}
        />
      </div>
      <div
        className="sr-only"
        role="status"
        aria-live="polite"
        aria-atomic="true"
      >
        {localNotice || announcement}
      </div>
      <div
        className="console"
        ref={scrollRef}
        onScroll={handleScroll}
        style={{ maxHeight: 80 }}
        role="log"
        tabIndex={output ? 0 : -1}
        aria-label={t("studio.hook.output_aria")}
        aria-live="off"
        aria-busy={displayStatus === "running"}
      >
        {output}
      </div>
    </div>
  );
});
