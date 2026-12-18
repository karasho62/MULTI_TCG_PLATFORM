import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  LogRingBuffer,
  StudioApiError,
  apiUrl,
  appendBoundedLog,
  getApiErrorInfo,
  isAbortError,
  isSafeHttpUrl,
  studioApi,
  subscribeToJobStream,
} from "../api.js";
import {
  MockEventSource,
  installMockEventSource,
} from "./mock-event-source.js";

describe("LogRingBuffer & log helpers", () => {
  it("appends chunks, caches render, and resets cleanly", () => {
    const ring = new LogRingBuffer(100, 10);
    expect(ring.render()).toBe("");
    ring.push("");
    expect(ring.render()).toBe("");

    ring.push("alpha\n");
    ring.push("beta");
    expect(ring.render()).toBe("alpha\nbeta");
    expect(ring.render()).toBe("alpha\nbeta");

    ring.reset("fresh");
    expect(ring.render()).toBe("fresh");
  });

  it("truncates when maxChars is exceeded and prepends truncation marker", () => {
    const ring = new LogRingBuffer(40, 100);
    ring.push("12345678901234567890");
    ring.push("abcdefghijklmnopqrstuvwxyz");
    const rendered = ring.render();
    expect(rendered.startsWith("\n[output truncated]\n")).toBe(true);
    expect(rendered.length).toBeLessThanOrEqual(40);
    expect(rendered.endsWith("ghijklmnopqrstuvwxyz")).toBe(true);
  });

  it("truncates by maxLines and compacts head after > 64 dropped chunks", () => {
    const ring = new LogRingBuffer(50_000, 3);
    for (let i = 1; i <= 70; i++) {
      ring.push(`line-${i}\n`);
    }
    const rendered = ring.render();
    expect(rendered.startsWith("\n[output truncated]\n")).toBe(true);
    expect(rendered).toContain("line-68\nline-69\nline-70\n");
    expect(rendered).not.toContain("line-67\n");
  });

  it("bounds strings via appendBoundedLog", () => {
    expect(appendBoundedLog("abc", "def", 10)).toBe("abcdef");
    const bounded = appendBoundedLog("1234567890", "abcdefghij", 19);
    expect(bounded).toBe("\n[output truncated]");
    const sliced = appendBoundedLog("1234567890123456", "abcdefghij", 25);
    expect(sliced.length).toBe(25);
    expect(sliced.startsWith("\n[output truncated]\n")).toBe(true);
    expect(sliced.endsWith("fghij")).toBe(true);
  });
});

describe("API helpers & StudioApiError", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("computes retryable flags and extracts error info", () => {
    const e429 = new StudioApiError({
      status: 429,
      code: "JOB_CONCURRENCY_LIMIT",
      message: "too many",
    });
    expect(e429.retryable).toBe(true);
    expect(getApiErrorInfo(e429)).toEqual({
      status: 429,
      code: "JOB_CONCURRENCY_LIMIT",
      message: "too many",
      details: undefined,
      retryable: true,
    });

    const e400 = new StudioApiError({
      status: 400,
      code: "VALIDATION_ERROR",
      message: "bad input",
      details: [{ field: "packId", message: "required" }],
    });
    expect(e400.retryable).toBe(false);

    const e408 = new StudioApiError({
      status: 408,
      code: "REQUEST_TIMEOUT",
      message: "timed out",
    });
    expect(e408.retryable).toBe(true);

    expect(getApiErrorInfo(new Error("boom"))).toEqual({
      status: 0,
      code: "CLIENT_ERROR",
      message: "boom",
      details: undefined,
      retryable: false,
    });
  });

  it("validates http/https URLs and AbortError instances", () => {
    expect(isSafeHttpUrl("http://127.0.0.1:7351")).toBe(true);
    expect(isSafeHttpUrl("https://example.com/console")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpUrl("not-a-url")).toBe(false);

    expect(isAbortError(new DOMException("aborted", "AbortError"))).toBe(true);
    const err = new Error("aborted");
    err.name = "AbortError";
    expect(isAbortError(err)).toBe(true);
    expect(isAbortError(new Error("other"))).toBe(false);
  });

  it("resolves API paths relative to baseUrl cleanly", () => {
    expect(apiUrl("/api/packs", "/")).toBe("/api/packs");
    expect(apiUrl("/api/packs", "./")).toBe("./api/packs");
    expect(apiUrl("/api/packs", "/studio/")).toBe("/studio/api/packs");
    expect(apiUrl("https://example.com/api/health", "/studio/")).toBe(
      "https://example.com/api/health",
    );
  });

  it("maps internal request timeouts to retryable REQUEST_TIMEOUT while preserving caller abort", async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn<typeof fetch>((_input, init) => {
        return new Promise((_resolve, reject) => {
          const sig = init?.signal;
          if (sig) {
            sig.addEventListener("abort", () => {
              reject(new DOMException("Aborted", "AbortError"));
            });
          }
        });
      });
      vi.stubGlobal("fetch", fetchMock);

      const timeoutPromise = studioApi.getSettings();
      const captured = timeoutPromise.catch((err) => err);
      await vi.advanceTimersByTimeAsync(15_000);
      await expect(captured).resolves.toMatchObject({
        name: "StudioApiError",
        status: 408,
        code: "REQUEST_TIMEOUT",
        retryable: true,
      });

      const callerAbort = new AbortController();
      const callerPromise = studioApi.getSettings(callerAbort.signal);
      const callerCaptured = callerPromise.catch((err) => err);
      callerAbort.abort();
      const callerErr = await callerCaptured;
      expect(isAbortError(callerErr)).toBe(true);
      expect(callerErr).not.toBeInstanceOf(StudioApiError);
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles JSON success, error envelopes, invalid JSON, and network failures", async () => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ packs: [] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await expect(studioApi.listPacks()).resolves.toEqual({ packs: [] });

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: {
            code: "INVALID_PACK_ID",
            message: "Invalid pack ID",
            details: [{ field: "packId", message: "Bad chars" }],
          },
        }),
        { status: 400 },
      ),
    );
    await expect(studioApi.getPackDetail("bad/id")).rejects.toMatchObject({
      name: "StudioApiError",
      status: 400,
      code: "INVALID_PACK_ID",
      message: "Invalid pack ID",
      details: [{ field: "packId", message: "Bad chars" }],
    });

    fetchMock.mockResolvedValueOnce(
      new Response("<html>oops</html>", { status: 200 }),
    );
    await expect(studioApi.getSettings()).rejects.toMatchObject({
      code: "INVALID_RESPONSE",
      status: 200,
    });

    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(studioApi.getDoctor()).rejects.toMatchObject({
      code: "NETWORK_ERROR",
      retryable: true,
    });
  });
});

describe("subscribeToJobStream", () => {
  let restoreEventSource: () => void;

  beforeEach(() => {
    restoreEventSource = installMockEventSource();
    vi.useFakeTimers();
  });

  afterEach(() => {
    restoreEventSource();
    vi.unstubAllGlobals();
  });

  it("tracks monotonic data.offset across snapshots, chunks, and SSE reconnect", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          jobId: "job-1",
          task: "test",
          label: "Test Job",
          status: "running",
          exitCode: null,
          output: "tail",
          startedAt: "2026-01-01T00:00:00Z",
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const onSnapshot = vi.fn();
    const onChunk = vi.fn();
    const onReconnecting = vi.fn();
    const onDone = vi.fn();

    const unsub = subscribeToJobStream("job-1", {
      onSnapshot,
      onChunk,
      onReconnecting,
      onDone,
    });

    expect(MockEventSource.instances).toHaveLength(1);
    const es1 = MockEventSource.instances[0]!;
    expect(es1.url).toBe("/api/jobs/job-1/stream");

    // Snapshot reports monotonic server offset 1024 even though output tail is shorter
    es1.emit("snapshot", {
      jobId: "job-1",
      status: "running",
      exitCode: null,
      output: "initial\n",
      offset: 1024,
      resumed: false,
    });
    expect(onSnapshot).toHaveBeenCalledWith({
      jobId: "job-1",
      status: "running",
      exitCode: null,
      output: "initial\n",
      offset: 1024,
    });

    // Chunk reports monotonic offset 1040
    es1.emit("chunk", { chunk: "step-1\n", offset: 1040 });
    vi.advanceTimersByTime(60);
    expect(onChunk).toHaveBeenCalledWith("step-1\n", 1040);

    // Simulate stream drop while job is still running
    es1.triggerError();
    await vi.advanceTimersByTimeAsync(0);
    expect(onReconnecting).toHaveBeenCalledWith(1);

    // Advance past 500ms first backoff -> reconnects with ?offset=1040
    await vi.advanceTimersByTimeAsync(500);
    expect(MockEventSource.instances).toHaveLength(2);
    const es2 = MockEventSource.instances[1]!;
    expect(es2.url).toBe("/api/jobs/job-1/stream?offset=1040");

    es2.emit("snapshot", {
      jobId: "job-1",
      status: "running",
      exitCode: null,
      output: "missed-line\n",
      offset: 1052,
      resumed: true,
    });
    expect(onSnapshot).toHaveBeenLastCalledWith({
      jobId: "job-1",
      status: "running",
      exitCode: null,
      output: "missed-line\n",
      offset: 1052,
      resumed: true,
    });

    // Chunk without explicit offset falls back to adding chunk.length
    es2.emit("chunk", { chunk: "done-line\n" });
    es2.emit("done", { status: "succeeded", exitCode: 0 });

    expect(onChunk).toHaveBeenLastCalledWith("done-line\n", 1062);
    expect(onDone).toHaveBeenCalledWith({ status: "succeeded", exitCode: 0 });
    expect(es2.closed).toBe(true);
    unsub();
  });

  it("completes immediately if getJob shows finished during error recovery", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          jobId: "job-2",
          task: "build",
          label: "Build",
          status: "succeeded",
          exitCode: 0,
          output: "all done\n",
          startedAt: "2026-01-01T00:00:00Z",
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const onSnapshot = vi.fn();
    const onDone = vi.fn();
    const onError = vi.fn();

    const unsub = subscribeToJobStream("job-2", {
      onSnapshot,
      onChunk: vi.fn(),
      onDone,
      onError,
    });

    MockEventSource.instances[0]!.triggerError();
    await vi.advanceTimersByTimeAsync(0);

    expect(onSnapshot).toHaveBeenCalledWith(
      expect.objectContaining({ status: "succeeded", output: "all done\n" }),
    );
    expect(onDone).toHaveBeenCalledWith({ status: "succeeded", exitCode: 0 });
    expect(onError).not.toHaveBeenCalled();
    unsub();
  });

  it("emits SSE_DISCONNECTED after exhausting reconnect attempts", async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            jobId: "job-3",
            task: "test",
            label: "Test",
            status: "running",
            exitCode: null,
            output: "",
            startedAt: "2026-01-01T00:00:00Z",
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const onReconnecting = vi.fn();
    const onError = vi.fn();

    const unsub = subscribeToJobStream("job-3", {
      onSnapshot: vi.fn(),
      onChunk: vi.fn(),
      onReconnecting,
      onDone: vi.fn(),
      onError,
    });

    for (const delay of [500, 1500, 3000, 5000]) {
      MockEventSource.instances.at(-1)!.triggerError();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(delay);
    }
    MockEventSource.instances.at(-1)!.triggerError();
    await vi.advanceTimersByTimeAsync(0);

    expect(onReconnecting).toHaveBeenCalledTimes(4);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]![0]).toMatchObject({
      code: "SSE_DISCONNECTED",
    });
    unsub();
  });

  it("supports initialOffset and keeps reconnecting when getJob rejects transiently", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockRejectedValue(new TypeError("Network glitch"));
    vi.stubGlobal("fetch", fetchMock);

    const onReconnecting = vi.fn();
    const onError = vi.fn();

    const unsub = subscribeToJobStream(
      "job-4",
      {
        onSnapshot: vi.fn(),
        onChunk: vi.fn(),
        onReconnecting,
        onDone: vi.fn(),
        onError,
      },
      256,
    );

    const es1 = MockEventSource.instances[0]!;
    expect(es1.url).toBe("/api/jobs/job-4/stream?offset=256");

    es1.triggerError();
    await vi.advanceTimersByTimeAsync(0);
    expect(onReconnecting).toHaveBeenCalledWith(1);
    expect(onError).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(500);
    expect(MockEventSource.instances).toHaveLength(2);
    expect(MockEventSource.instances[1]!.url).toBe(
      "/api/jobs/job-4/stream?offset=256",
    );
    unsub();
  });

  it("supports /studio/ baseUrl SSE routing and detects 503 SSE_CLIENT_LIMIT", async () => {
    const fetchMock = vi.fn<typeof fetch>((input) => {
      const url = String(input);
      if (url.endsWith("/api/doctor")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              runtime: { activeSseStreams: 32 },
            }),
            { status: 200 },
          ),
        );
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            jobId: "job-5",
            task: "test",
            label: "Limit Job",
            status: "running",
            exitCode: null,
            output: "",
            startedAt: "2026-01-01T00:00:00Z",
          }),
          { status: 200 },
        ),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const onError = vi.fn();
    const unsub = subscribeToJobStream(
      "job-5",
      {
        onSnapshot: vi.fn(),
        onChunk: vi.fn(),
        onDone: vi.fn(),
        onError,
      },
      128,
      "/studio/",
    );

    expect(MockEventSource.instances[0]!.url).toBe(
      "/studio/api/jobs/job-5/stream?offset=128",
    );

    for (const delay of [500, 1500, 3000, 5000]) {
      MockEventSource.instances.at(-1)!.triggerError();
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(delay);
    }
    MockEventSource.instances.at(-1)!.triggerError();
    await vi.advanceTimersByTimeAsync(0);

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0]![0]).toMatchObject({
      status: 503,
      code: "SSE_CLIENT_LIMIT",
      retryable: false,
    });
    unsub();

    // Filtered replay query & delete replay request contract
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ replays: [] }), { status: 200 }),
    );
    await studioApi.listNakamaReplays({
      packId: "demo-elements",
      formatId: "standard",
    });
    expect(fetchMock.mock.calls.at(-1)![0]).toBe(
      "/api/nakama/replays?packId=demo-elements&formatId=standard",
    );

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ deleted: true, replayId: "rep-1" }), {
        status: 200,
      }),
    );
    await expect(studioApi.deleteNakamaReplay("rep-1")).resolves.toEqual({
      deleted: true,
      replayId: "rep-1",
    });
    const deleteCall = fetchMock.mock.calls.at(-1)!;
    expect(deleteCall[0]).toBe("/api/nakama/replays/rep-1");
    expect(deleteCall[1]).toMatchObject({
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });

    // Wave 12: outcome + sinceMs/untilMs replay query, recoverNakamaSeries, batch-delete, prune-rooms
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ replays: [] }), { status: 200 }),
    );
    await studioApi.listNakamaReplays({
      packId: "demo-elements",
      formatId: "standard",
      outcome: "win",
      sinceMs: 0,
      untilMs: 1_700_000_000_000,
    });
    expect(fetchMock.mock.calls.at(-1)![0]).toBe(
      "/api/nakama/replays?packId=demo-elements&formatId=standard&outcome=win&sinceMs=0&untilMs=1700000000000",
    );

    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ seriesCode: "SER01", recovered: true }), {
        status: 200,
      }),
    );
    await expect(studioApi.recoverNakamaSeries("SER01")).resolves.toEqual({
      seriesCode: "SER01",
      recovered: true,
    });
    expect(fetchMock.mock.calls.at(-1)![0]).toBe(
      "/api/nakama/series/SER01/recover",
    );
    expect(fetchMock.mock.calls.at(-1)![1]).toMatchObject({
      method: "POST",
      body: "{}",
    });

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ deletedIds: ["rep-1"], missingIds: ["rep-2"] }),
        { status: 200 },
      ),
    );
    await expect(
      studioApi.deleteNakamaReplaysBatch(["rep-1", "rep-2"]),
    ).resolves.toEqual({
      deletedIds: ["rep-1"],
      missingIds: ["rep-2"],
    });
    expect(fetchMock.mock.calls.at(-1)![0]).toBe(
      "/api/nakama/replays/batch-delete",
    );
    expect(fetchMock.mock.calls.at(-1)![1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ replayIds: ["rep-1", "rep-2"] }),
    });

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({ deletedRooms: 2, deletedSeries: 1, scanned: 5 }),
        { status: 200 },
      ),
    );
    await expect(
      studioApi.pruneNakamaRooms({ maxDeletes: 20 }),
    ).resolves.toEqual({
      deletedRooms: 2,
      deletedSeries: 1,
      scanned: 5,
    });
    expect(fetchMock.mock.calls.at(-1)![0]).toBe("/api/nakama/ops/prune-rooms");
    expect(fetchMock.mock.calls.at(-1)![1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ maxDeletes: 20 }),
    });

    // Wave 13: pruneNakamaReplays, RATE_LIMITED vs INVALID_CURSOR retryability, and SSE shutdown event
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ deletedReplays: 4, scanned: 10 }), {
        status: 200,
      }),
    );
    await expect(
      studioApi.pruneNakamaReplays({ maxDeletes: 50, cursor: "c1" }),
    ).resolves.toEqual({ deletedReplays: 4, scanned: 10 });
    expect(fetchMock.mock.calls.at(-1)![0]).toBe(
      "/api/nakama/ops/prune-replays",
    );
    expect(fetchMock.mock.calls.at(-1)![1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ maxDeletes: 50, cursor: "c1" }),
    });

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { code: "RATE_LIMITED", message: "slow down" },
        }),
        { status: 429 },
      ),
    );
    await expect(
      studioApi.pruneNakamaReplays({ maxDeletes: 10 }),
    ).rejects.toMatchObject({
      status: 429,
      code: "RATE_LIMITED",
      retryable: true,
    });

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          error: { code: "INVALID_CURSOR", message: "bad cursor" },
        }),
        { status: 400 },
      ),
    );
    await expect(
      studioApi.pruneNakamaReplays({ cursor: "bad" }),
    ).rejects.toMatchObject({
      status: 400,
      code: "INVALID_CURSOR",
      retryable: false,
    });

    const onShutdownError = vi.fn();
    const unsubShutdown = subscribeToJobStream("job-shutdown", {
      onSnapshot: vi.fn(),
      onChunk: vi.fn(),
      onDone: vi.fn(),
      onError: onShutdownError,
    });
    const shutdownEs = MockEventSource.instances.at(-1)!;
    shutdownEs.emit("shutdown", JSON.stringify({ reason: "maintenance" }));
    expect(shutdownEs.closed).toBe(true);
    expect(onShutdownError).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 503,
        code: "SHUTDOWN",
        message: "maintenance",
        retryable: false,
      }),
    );
    unsubShutdown();
  });

  it("handles OpenAPI spec, text/plain Prometheus GET preview, subpath base URLs, and delta replay frames", async () => {
    expect(apiUrl("/api/openapi.json", "./")).toBe("./api/openapi.json");
    expect(apiUrl("/api/openapi.json", "/studio/")).toBe(
      "/studio/api/openapi.json",
    );

    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal("fetch", fetchMock);

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          openapi: "3.1.0",
          info: { title: "Studio", version: "1.0.0" },
          paths: {},
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );
    const spec = await studioApi.getOpenApiSpec();
    expect(spec.openapi).toBe("3.1.0");
    expect(fetchMock.mock.calls.at(-1)![0]).toBe("/api/openapi.json");

    fetchMock.mockResolvedValueOnce(
      new Response(
        '# TYPE tcg_ops_prune_calls_total counter\ntcg_ops_prune_calls_total{op="rooms"} 2\n',
        {
          status: 200,
          headers: {
            "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
          },
        },
      ),
    );
    const metricsPreview = await studioApi.readOnlyGetPreview(
      "/api/nakama/metrics",
    );
    expect(metricsPreview.format).toBe("text");
    expect(metricsPreview.rawText).toContain("tcg_ops_prune_calls_total");
    expect(fetchMock.mock.calls.at(-1)![0]).toBe("/api/nakama/metrics");

    const beforeBlockedCalls = fetchMock.mock.calls.length;
    await expect(
      studioApi.readOnlyGetPreview("/api/nakama/ops/prune-rooms"),
    ).rejects.toMatchObject({
      status: 400,
      code: "CLIENT_ERROR",
      retryable: false,
    });
    expect(fetchMock.mock.calls.length).toBe(beforeBlockedCalls);

    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          totalFrames: 1,
          startStep: 0,
          nextStartStep: 1,
          truncated: false,
          frames: [],
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );
    await studioApi.getNakamaReplayFrames("rep-1", {
      viewerKind: "seat",
      viewerSeat: 1,
      maxFrames: 50,
      compactTopology: true,
      deltaEncode: true,
    });
    expect(fetchMock.mock.calls.at(-1)![0]).toBe(
      "/api/nakama/replays/rep-1/frames?viewerKind=seat&viewerSeat=1&maxFrames=50&compactTopology=true&deltaEncode=true",
    );
  });
});
