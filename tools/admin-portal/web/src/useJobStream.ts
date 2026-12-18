import { useCallback, useEffect, useRef, useState, type UIEvent } from "react";
import type { JobRecord } from "../../server/studio-types.js";
import { LogRingBuffer, subscribeToJobStream } from "./api.js";
import { useI18n } from "./i18n.js";

/**
 * Streams job stdout/stderr via SSE into an O(1) bounded LogRingBuffer with
 * bottom-pinned auto-scroll, reconnect backoff, and concise lifecycle announcements.
 */
export function useJobStream(options: {
  job: JobRecord | null;
  onDone?: (done: {
    jobId: string;
    status: JobRecord["status"];
    exitCode: number;
  }) => void;
  onError?: (err: Error) => void;
}) {
  const { job, onDone, onError } = options;
  const { t } = useI18n();
  const tRef = useRef(t);
  tRef.current = t;
  const activeJobId = job?.jobId ?? null;
  const initialStatus = job?.status ?? null;
  const initialOutput = job?.output ?? "";
  const jobLabel = job?.label ?? "Job";

  const isRunning = initialStatus === "running";
  const ringRef = useRef<LogRingBuffer>(new LogRingBuffer());
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const isPinnedRef = useRef(true);
  const sessionKeyRef = useRef<string | null>(null);
  const lastOffsetRef = useRef(0);
  const activeJobIdRef = useRef(activeJobId);
  activeJobIdRef.current = activeJobId;
  const manualReconnectJobRef = useRef<string | null>(null);
  const hasStreamedRef = useRef(false);
  const doneFiredRef = useRef(false);
  const initialStatusRef = useRef(initialStatus);
  initialStatusRef.current = initialStatus;
  const initialOutputRef = useRef(initialOutput);
  initialOutputRef.current = initialOutput;
  const exitCodeRef = useRef(job?.exitCode ?? null);
  exitCodeRef.current = job?.exitCode ?? null;
  const jobLabelRef = useRef(jobLabel);
  jobLabelRef.current = jobLabel;
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const [output, setOutput] = useState("");
  const [status, setStatus] = useState<JobRecord["status"] | null>(null);
  const [reconnectingAttempt, setReconnectingAttempt] = useState(0);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [isAtBottom, setIsAtBottom] = useState(true);
  const [isTruncated, setIsTruncated] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const [reconnectToken, setReconnectToken] = useState(0);

  useEffect(() => {
    setReconnectingAttempt(0);
    setStreamError(null);
    if (!activeJobId) {
      sessionKeyRef.current = null;
      lastOffsetRef.current = 0;
      manualReconnectJobRef.current = null;
      hasStreamedRef.current = false;
      doneFiredRef.current = false;
      ringRef.current.reset("");
      setOutput("");
      setIsTruncated(false);
      setStatus(null);
      setAnnouncement("");
      return;
    }

    const sessionKey = `${activeJobId}:${reconnectToken}`;
    const isNewSession = sessionKeyRef.current !== sessionKey;
    const isManualReconnect =
      manualReconnectJobRef.current === activeJobId && reconnectToken > 0;
    manualReconnectJobRef.current = null;
    if (isNewSession && !isManualReconnect) {
      sessionKeyRef.current = sessionKey;
      lastOffsetRef.current = 0;
      hasStreamedRef.current = false;
      doneFiredRef.current = !isRunning;
      ringRef.current.reset(initialOutputRef.current);
      setOutput(ringRef.current.render());
      setIsTruncated(ringRef.current.isTruncated());
      isPinnedRef.current = true;
      setIsAtBottom(true);
    } else if (isNewSession && isManualReconnect) {
      sessionKeyRef.current = sessionKey;
      doneFiredRef.current = !isRunning;
    } else if (!isRunning && !doneFiredRef.current) {
      // Transitioned running -> non-running (e.g. REST cancelJob) before SSE done arrived.
      doneFiredRef.current = true;
      const nextOut = initialOutputRef.current;
      const curOut = ringRef.current.render();
      if (!hasStreamedRef.current) {
        if (nextOut.length > curOut.length) {
          ringRef.current.reset(nextOut);
          setOutput(ringRef.current.render());
          setIsTruncated(ringRef.current.isTruncated());
        }
      } else if (nextOut) {
        if (nextOut.startsWith(curOut) && nextOut.length > curOut.length) {
          ringRef.current.push(nextOut.slice(curOut.length));
          setOutput(ringRef.current.render());
          setIsTruncated(ringRef.current.isTruncated());
        } else if (
          nextOut.endsWith("\n[cancelled]\n") &&
          !curOut.endsWith("\n[cancelled]\n")
        ) {
          ringRef.current.push("\n[cancelled]\n");
          setOutput(ringRef.current.render());
          setIsTruncated(ringRef.current.isTruncated());
        }
      }
      const nextStatus = initialStatusRef.current ?? "failed";
      const exitCode =
        exitCodeRef.current ?? (nextStatus === "succeeded" ? 0 : 1);
      setStatus(nextStatus);
      setAnnouncement(
        tRef.current("common.stream.done_announce", {
          label: jobLabelRef.current,
          status: nextStatus,
          code: exitCode,
        }),
      );
      onDoneRef.current?.({
        jobId: activeJobId,
        status: nextStatus,
        exitCode,
      });
      return;
    } else if (
      !hasStreamedRef.current &&
      initialOutputRef.current.length > ringRef.current.render().length
    ) {
      ringRef.current.reset(initialOutputRef.current);
      setOutput(ringRef.current.render());
      setIsTruncated(ringRef.current.isTruncated());
    }
    setStatus(initialStatusRef.current);

    if (!isRunning) {
      return;
    }
    const activeLabel = jobLabelRef.current;
    setAnnouncement(
      tRef.current("common.stream.started", { label: activeLabel }),
    );

    const resumeOffset = isManualReconnect ? lastOffsetRef.current : 0;
    const unsub = subscribeToJobStream(
      activeJobId,
      {
        onReconnecting: (attempt) => {
          setReconnectingAttempt(attempt);
          setAnnouncement(
            tRef.current("common.stream.reconnecting_announce", {
              label: jobLabelRef.current,
              attempt,
            }),
          );
        },
        onSnapshot: (snap) => {
          hasStreamedRef.current = true;
          setReconnectingAttempt(0);
          setStreamError(null);
          lastOffsetRef.current =
            typeof snap.offset === "number"
              ? Math.max(lastOffsetRef.current, snap.offset)
              : Math.max(lastOffsetRef.current, snap.output.length);
          if (snap.resumed) {
            ringRef.current.push(snap.output);
          } else {
            ringRef.current.reset(snap.output);
          }
          setOutput(ringRef.current.render());
          setIsTruncated(ringRef.current.isTruncated());
          setStatus(snap.status);
        },
        onChunk: (chunk, offset) => {
          hasStreamedRef.current = true;
          setReconnectingAttempt(0);
          lastOffsetRef.current =
            typeof offset === "number"
              ? Math.max(lastOffsetRef.current, offset)
              : lastOffsetRef.current + chunk.length;
          ringRef.current.push(chunk);
          setOutput(ringRef.current.render());
          setIsTruncated(ringRef.current.isTruncated());
        },
        onError: (err) => {
          setReconnectingAttempt(0);
          setStreamError(err.message);
          setAnnouncement(
            tRef.current("common.stream.error_announce", {
              label: jobLabelRef.current,
              message: err.message,
            }),
          );
          onErrorRef.current?.(err);
        },
        onDone: (done) => {
          if (doneFiredRef.current) return;
          doneFiredRef.current = true;
          setReconnectingAttempt(0);
          setStreamError(null);
          setStatus(done.status);
          setAnnouncement(
            tRef.current("common.stream.done_announce", {
              label: jobLabelRef.current,
              status: done.status,
              code: done.exitCode,
            }),
          );
          onDoneRef.current?.({
            jobId: activeJobId,
            status: done.status,
            exitCode: done.exitCode,
          });
        },
      },
      resumeOffset,
    );
    return unsub;
  }, [activeJobId, isRunning, reconnectToken]);

  useEffect(() => {
    const el = scrollRef.current;
    if (el && isPinnedRef.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [output]);

  const handleScroll = useCallback((e: UIEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 28;
    isPinnedRef.current = pinned;
    setIsAtBottom(pinned);
  }, []);

  const jumpToLatest = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    isPinnedRef.current = true;
    setIsAtBottom(true);
    el.scrollTop = el.scrollHeight;
  }, []);

  const reconnect = useCallback(() => {
    manualReconnectJobRef.current = activeJobIdRef.current;
    setStreamError(null);
    setReconnectToken((n) => n + 1);
  }, []);

  const syncManualStatus = useCallback(
    (nextStatus: JobRecord["status"], nextOutput?: string) => {
      if (nextStatus !== "running") {
        doneFiredRef.current = true;
      }
      setStatus(nextStatus);
      if (nextOutput !== undefined) {
        ringRef.current.reset(nextOutput);
        setOutput(ringRef.current.render());
        setIsTruncated(ringRef.current.isTruncated());
      }
      setAnnouncement(
        tRef.current("common.stream.manual_announce", {
          label: jobLabelRef.current,
          status: nextStatus,
        }),
      );
    },
    [],
  );

  return {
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
    syncManualStatus,
  };
}
