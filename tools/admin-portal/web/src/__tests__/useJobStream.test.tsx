import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { JobRecord } from "../../../server/studio-types.js";
import { useJobStream } from "../useJobStream.js";
import {
  MockEventSource,
  installMockEventSource,
} from "./mock-event-source.js";

function makeJob(overrides: Partial<JobRecord> = {}): JobRecord {
  return {
    jobId: "job-100",
    task: "test",
    label: "Unit Suite",
    command: "npm test",
    cwd: "/workspace",
    status: "running",
    exitCode: null,
    startedAt: "2026-01-01T00:00:00Z",
    output: "",
    ...overrides,
  };
}

function JobStreamHarness({
  job,
  onDone,
  onError,
}: {
  job: JobRecord | null;
  onDone?: (done: {
    jobId: string;
    status: JobRecord["status"];
    exitCode: number;
  }) => void;
  onError?: (err: Error) => void;
}) {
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
    syncManualStatus,
  } = useJobStream({
    job,
    ...(onDone ? { onDone } : {}),
    ...(onError ? { onError } : {}),
  });

  return (
    <div>
      <div data-testid="status">{status ?? "none"}</div>
      <div data-testid="reconnect-attempt">{reconnectingAttempt}</div>
      <div data-testid="stream-error">{streamError ?? ""}</div>
      <div data-testid="at-bottom">{String(isAtBottom)}</div>
      <div data-testid="is-truncated">{String(isTruncated)}</div>
      <div data-testid="announcement" role="status">
        {announcement}
      </div>
      <div
        data-testid="console"
        ref={scrollRef}
        onScroll={handleScroll}
        role="log"
      >
        {output}
      </div>
      <button type="button" onClick={jumpToLatest}>
        Jump
      </button>
      <button type="button" onClick={reconnect}>
        Reconnect
      </button>
      <button
        type="button"
        onClick={() => syncManualStatus("failed", "manual output\n")}
      >
        ManualFail
      </button>
    </div>
  );
}

describe("useJobStream", () => {
  let restoreEventSource: () => void;

  beforeEach(() => {
    restoreEventSource = installMockEventSource();
    vi.useFakeTimers();
  });

  afterEach(() => {
    restoreEventSource();
    vi.unstubAllGlobals();
  });

  it("resets state for null job and renders static output for completed jobs", () => {
    const { rerender } = render(<JobStreamHarness job={null} />);
    expect(screen.getByTestId("status")).toHaveTextContent("none");
    expect(screen.getByTestId("console")).toHaveTextContent("");
    expect(MockEventSource.instances).toHaveLength(0);

    rerender(
      <JobStreamHarness
        job={makeJob({
          status: "succeeded",
          exitCode: 0,
          output: "cached output\n",
        })}
      />,
    );
    expect(screen.getByTestId("status")).toHaveTextContent("succeeded");
    expect(screen.getByTestId("console")).toHaveTextContent("cached output");
    expect(MockEventSource.instances).toHaveLength(0);
  });

  it("streams snapshot, chunks, and done events into the log buffer", () => {
    const onDone = vi.fn();
    render(<JobStreamHarness job={makeJob()} onDone={onDone} />);

    expect(MockEventSource.instances).toHaveLength(1);
    expect(screen.getByTestId("announcement")).toHaveTextContent(
      "Unit Suite started.",
    );

    const es = MockEventSource.instances[0]!;
    act(() => {
      es.emit("snapshot", {
        jobId: "job-100",
        status: "running",
        exitCode: null,
        output: "boot\n",
        offset: 5,
        resumed: false,
      });
    });
    expect(screen.getByTestId("console").textContent).toBe("boot\n");

    act(() => {
      es.emit("chunk", { chunk: "pass 1\n", offset: 12 });
      vi.advanceTimersByTime(60);
    });
    expect(screen.getByTestId("console").textContent).toBe("boot\npass 1\n");

    act(() => {
      es.emit("done", { status: "succeeded", exitCode: 0 });
    });
    expect(screen.getByTestId("status")).toHaveTextContent("succeeded");
    expect(screen.getByTestId("announcement")).toHaveTextContent(
      "Unit Suite succeeded (exit 0).",
    );
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledWith({
      jobId: "job-100",
      status: "succeeded",
      exitCode: 0,
    });
  });

  it("handles running -> cancelled prop transition before SSE done arrives", () => {
    const onDone = vi.fn();
    const { rerender } = render(
      <JobStreamHarness job={makeJob({ output: "line1\n" })} onDone={onDone} />,
    );
    const es = MockEventSource.instances[0]!;
    act(() => {
      es.emit("snapshot", {
        jobId: "job-100",
        status: "running",
        exitCode: null,
        output: "line1\n",
        offset: 6,
        resumed: false,
      });
    });

    rerender(
      <JobStreamHarness
        job={makeJob({
          status: "failed",
          exitCode: 130,
          output: "line1\n\n[cancelled]\n",
        })}
        onDone={onDone}
      />,
    );

    expect(screen.getByTestId("status")).toHaveTextContent("failed");
    expect(screen.getByTestId("console").textContent).toContain("[cancelled]");
    expect(onDone).toHaveBeenCalledWith({
      jobId: "job-100",
      status: "failed",
      exitCode: 130,
    });
  });

  it("supports scroll pinning, jumpToLatest, manual status sync, and stream reconnect", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockImplementation(
        async () => new Response(JSON.stringify(makeJob()), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const onError = vi.fn();

    render(<JobStreamHarness job={makeJob()} onError={onError} />);

    const consoleEl = screen.getByTestId("console");
    Object.defineProperty(consoleEl, "scrollHeight", {
      configurable: true,
      value: 500,
    });
    Object.defineProperty(consoleEl, "clientHeight", {
      configurable: true,
      value: 100,
    });
    Object.defineProperty(consoleEl, "scrollTop", {
      configurable: true,
      writable: true,
      value: 0,
    });

    fireEvent.scroll(consoleEl);
    expect(screen.getByTestId("at-bottom")).toHaveTextContent("false");

    fireEvent.click(screen.getByRole("button", { name: "Jump" }));
    expect(screen.getByTestId("at-bottom")).toHaveTextContent("true");
    expect(consoleEl.scrollTop).toBe(500);

    // Trigger stream reconnect failure across all 4 backoff steps
    for (const delay of [500, 1500, 3000, 5000]) {
      await act(async () => {
        MockEventSource.instances.at(-1)!.triggerError();
        await vi.advanceTimersByTimeAsync(0);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(delay);
      });
    }
    await act(async () => {
      MockEventSource.instances.at(-1)!.triggerError();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(screen.getByTestId("stream-error")).toHaveTextContent(
      "Job stream disconnected",
    );
    expect(onError).toHaveBeenCalledTimes(1);

    // Manual reconnect opens a new EventSource
    const beforeCount = MockEventSource.instances.length;
    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(MockEventSource.instances.length).toBe(beforeCount + 1);
    expect(screen.getByTestId("stream-error")).toHaveTextContent("");

    // Manual status sync updates output & status
    fireEvent.click(screen.getByRole("button", { name: "ManualFail" }));
    expect(screen.getByTestId("status")).toHaveTextContent("failed");
    expect(screen.getByTestId("console").textContent).toBe("manual output\n");
  });

  it("preserves buffered output and resumes from lastOffset on manual reconnect", () => {
    const { rerender } = render(<JobStreamHarness job={makeJob()} />);
    const es1 = MockEventSource.instances[0]!;
    expect(es1.url).toBe("/api/jobs/job-100/stream");

    act(() => {
      es1.emit("snapshot", {
        jobId: "job-100",
        status: "running",
        exitCode: null,
        output: "boot\n",
        offset: 10,
        resumed: false,
      });
      es1.emit("chunk", { chunk: "step-1\n", offset: 17 });
      vi.advanceTimersByTime(60);
    });
    expect(screen.getByTestId("console").textContent).toBe("boot\nstep-1\n");

    fireEvent.click(screen.getByRole("button", { name: "Reconnect" }));
    expect(MockEventSource.instances).toHaveLength(2);
    const es2 = MockEventSource.instances[1]!;
    expect(es2.url).toBe("/api/jobs/job-100/stream?offset=17");
    expect(screen.getByTestId("console").textContent).toBe("boot\nstep-1\n");

    act(() => {
      es2.emit("snapshot", {
        jobId: "job-100",
        status: "running",
        exitCode: null,
        output: "step-2\n",
        offset: 24,
        resumed: true,
      });
    });
    expect(screen.getByTestId("console").textContent).toBe(
      "boot\nstep-1\nstep-2\n",
    );

    rerender(<JobStreamHarness job={makeJob({ jobId: "job-101" })} />);
    expect(screen.getByTestId("console").textContent).toBe("");
    expect(screen.getByTestId("is-truncated")).toHaveTextContent("false");
    expect(MockEventSource.instances[2]!.url).toBe("/api/jobs/job-101/stream");

    const esNew = MockEventSource.instances[2]!;
    act(() => {
      esNew.emit("chunk", { chunk: "x\n".repeat(2_050), offset: 4100 });
      vi.advanceTimersByTime(60);
    });
    expect(screen.getByTestId("is-truncated")).toHaveTextContent("true");
  });

  it("surfaces SSE_CLIENT_LIMIT immediately when job probe returns non-retryable 503 SSE_CLIENT_LIMIT", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            code: "SSE_CLIENT_LIMIT",
            message: "Active SSE client limit reached",
          },
        }),
        { status: 503 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);
    const onError = vi.fn();

    render(<JobStreamHarness job={makeJob()} onError={onError} />);
    await act(async () => {
      MockEventSource.instances[0]!.triggerError();
      await vi.advanceTimersByTimeAsync(0);
    });

    expect(MockEventSource.instances).toHaveLength(1);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 503,
        code: "SSE_CLIENT_LIMIT",
        retryable: false,
      }),
    );
    expect(screen.getByTestId("stream-error")).toHaveTextContent(
      "Active SSE client limit reached",
    );
    expect(screen.getByTestId("announcement")).toHaveTextContent(
      "Unit Suite stream error: Active SSE client limit reached",
    );
  });
});
