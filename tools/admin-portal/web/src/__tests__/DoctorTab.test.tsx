import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type {
  DoctorReport,
  JobRecord,
  StudioRuntimeInfo,
} from "../../../server/studio-types.js";
import { StudioApiError, studioApi } from "../api.js";
import { DoctorTab } from "../components/DoctorTab.js";
import { I18nProvider, UI_STRINGS } from "../i18n.js";
import {
  MockEventSource,
  installMockEventSource,
} from "./mock-event-source.js";

function makeRuntime(
  overrides: Partial<StudioRuntimeInfo> = {},
): StudioRuntimeInfo {
  return {
    mode: "container",
    hasNpm: false,
    hasPackageJson: false,
    nonLoopbackBind: false,
    hasAllowedHosts: false,
    hasAllowedOrigins: false,
    writableSettings: true,
    writablePacksCount: 0,
    readOnlyPacksCount: 1,
    uptimeSec: 125,
    rssBytes: 64 * 1024 * 1024,
    activeSseStreams: 2,
    activeJobs: 1,
    historyJobs: 4,
    cacheCounts: {
      cardFiles: 12,
      catalogIndexes: 2,
      authoringStores: 1,
    },
    ...overrides,
  };
}

function makeDoctorReport(overrides: Partial<DoctorReport> = {}): DoctorReport {
  return {
    generatedAt: "2026-01-01T00:00:00Z",
    platformRoot: "/workspace",
    protocolVersion: "1.0.0",
    sdkApiVersion: "0.1.0",
    runtime: makeRuntime(),
    checks: [{ id: "node", label: "Node.js", status: "ok", value: "v22" }],
    stagedPacks: [],
    packs: [
      {
        packId: "demo-elements",
        packVersion: "1.0.0",
        packDir: "/workspace/packs/demo-elements",
        source: "builtin",
        compat: {
          ok: true,
          protocolVersion: "1.0.0",
          sdkApiVersion: "0.1.0",
          errors: [],
          warnings: [],
        },
        trust: { trusted: false, configDigest: "abc" },
        hasDist: true,
        distFreshness: "fresh",
        stagingStatus: "fresh",
        writable: false,
      },
    ],
    ...overrides,
  };
}

describe("DoctorTab Wave 10 telemetry, guards, errorRetry & stream focus", () => {
  let restoreEventSource: () => void;

  beforeEach(() => {
    vi.restoreAllMocks();
    restoreEventSource = installMockEventSource();
  });

  afterEach(() => {
    restoreEventSource();
    vi.restoreAllMocks();
  });

  it("renders container telemetry, enforces aria-disabled guards on read-only/container tasks, and exposes Copy Log", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    vi.spyOn(studioApi, "getDoctor").mockResolvedValue(makeDoctorReport());
    vi.spyOn(studioApi, "listJobs").mockResolvedValue({
      jobs: [
        {
          jobId: "job-prev",
          task: "test",
          label: "Doctor Smoke",
          command: "npm test",
          cwd: "/workspace",
          status: "succeeded",
          exitCode: 0,
          startedAt: "2026-01-01T00:00:00Z",
          output: "all checks green\n",
        },
      ],
    });
    const runTaskSpy = vi.spyOn(studioApi, "runDoctorTask");

    render(
      <I18nProvider initialLocale="en">
        <DoctorTab activePackId="demo-elements" onPacksChanged={vi.fn()} />
      </I18nProvider>,
    );

    expect(
      await screen.findByText(UI_STRINGS["doctor.container_banner"].en),
    ).toBeInTheDocument();

    const telemetryRegion = screen.getByLabelText(
      UI_STRINGS["doctor.runtime.title"].en,
    );
    expect(telemetryRegion).toHaveTextContent("Mode: container");
    expect(telemetryRegion).toHaveTextContent("Uptime: 125s");
    expect(telemetryRegion).toHaveTextContent("RSS: 64 MB");
    expect(telemetryRegion).toHaveTextContent("SSE Streams: 2");
    expect(telemetryRegion).toHaveTextContent("Jobs: 1 active / 4 history");
    expect(telemetryRegion).toHaveTextContent(
      "Caches: 12 files · 2 indexes · 1 stores",
    );

    // Quick platform gate disabled in container mode
    const ciGate = screen.getByRole("button", { name: "Run ci:fast" });
    expect(ciGate).toHaveAttribute("aria-disabled", "true");
    await user.click(ciGate);
    expect(runTaskSpy).not.toHaveBeenCalled();

    // Read-only badge & disabled matrix gates
    expect(
      screen.getByText(UI_STRINGS["common.read_only"].en),
    ).toBeInTheDocument();
    const packTestBtn = screen.getByRole("button", {
      name: "Run test for demo-elements",
    });
    expect(packTestBtn).toHaveAttribute("aria-disabled", "true");

    // Copy Log button copies rendered output cleanly
    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["common.stream.copy_log"].en,
      }),
    );
    expect(writeText).toHaveBeenCalledWith("all checks green\n");
  });

  it("supports post-load errorRetry and moves focus to log console on stream Reconnect", async () => {
    vi.useFakeTimers();
    const runTaskSpy = vi
      .spyOn(studioApi, "runDoctorTask")
      .mockRejectedValueOnce(
        new StudioApiError({
          status: 500,
          code: "INTERNAL_ERROR",
          message: "Temporary failure",
        }),
      )
      .mockResolvedValueOnce({
        jobId: "job-live",
        task: "typecheck",
        label: "Typecheck",
        command: "npm run typecheck",
        cwd: "/workspace",
        status: "running",
        exitCode: null,
        startedAt: "2026-01-01T00:00:00Z",
        output: "",
      } satisfies JobRecord);

    vi.spyOn(studioApi, "getDoctor").mockResolvedValue(
      makeDoctorReport({
        runtime: makeRuntime({
          mode: "workspace",
          hasNpm: true,
          hasPackageJson: true,
          writablePacksCount: 1,
          readOnlyPacksCount: 0,
        }),
      }),
    );
    vi.spyOn(studioApi, "listJobs").mockResolvedValue({ jobs: [] });
    vi.spyOn(studioApi, "getJob").mockImplementation(async () => ({
      jobId: "job-live",
      task: "typecheck",
      label: "Typecheck",
      command: "npm run typecheck",
      cwd: "/workspace",
      status: "running",
      exitCode: null,
      startedAt: "2026-01-01T00:00:00Z",
      output: "",
    }));

    render(
      <I18nProvider initialLocale="en">
        <DoctorTab activePackId="demo-elements" onPacksChanged={vi.fn()} />
      </I18nProvider>,
    );

    await act(async () => {
      await Promise.resolve();
    });
    const gateBtn = screen.getByRole("button", { name: "Run ci:fast" });
    expect(gateBtn).toHaveAttribute("aria-disabled", "false");

    await act(async () => {
      fireEvent.click(gateBtn);
      await Promise.resolve();
    });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("[INTERNAL_ERROR]");

    await act(async () => {
      fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
      await Promise.resolve();
    });
    expect(runTaskSpy).toHaveBeenCalledTimes(2);
    expect(MockEventSource.instances).toHaveLength(1);

    // Exhaust 4 SSE reconnect attempts, then verify Reconnect moves focus to role="log"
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

    const reconnectBtn = screen.getByRole("button", {
      name: UI_STRINGS["common.stream.reconnect"].en,
    });
    reconnectBtn.focus();
    fireEvent.click(reconnectBtn);
    expect(screen.getByRole("log")).toHaveFocus();
  });

  it("renders DoctorReport.runtime.llmStats counters, circuit status, and localized PackMatrixRow labels", async () => {
    const report = makeDoctorReport({
      runtime: makeRuntime({
        mode: "workspace",
        hasNpm: true,
        hasPackageJson: true,
        llmStats: {
          llmRequests: 12,
          llmRetries: 2,
          llmRateLimited: 1,
          llmCircuitOpen: 1,
          llmTimeouts: 1,
          llmInvalidJson: 2,
          llmUpstreamErrors: 0,
        },
      }),
    });
    report.packs[0] = {
      ...report.packs[0]!,
      stagingStatus: "stale",
      orphan: true,
      distContentSha256: "aaaa1111bbbb",
      stagedContentSha256: "cccc2222dddd",
    };
    vi.spyOn(studioApi, "getDoctor").mockResolvedValue(report);
    vi.spyOn(studioApi, "listJobs").mockResolvedValue({ jobs: [] });

    render(
      <I18nProvider initialLocale="ja">
        <DoctorTab activePackId="demo-elements" onPacksChanged={vi.fn()} />
      </I18nProvider>,
    );

    const strip = await screen.findByLabelText(
      UI_STRINGS["doctor.runtime.title"].ja,
    );
    expect(strip).toHaveTextContent("LLM: リクエスト 12 · リトライ 2 · 429 1");
    expect(strip).toHaveTextContent("LLM 遮断中 (1)");
    expect(strip).toHaveTextContent("タイムアウト 1 · 不正JSON 2 · 上流 0");
    expect(
      screen.getByText(UI_STRINGS["doctor.staging.orphan"].ja),
    ).toBeInTheDocument();
    expect(screen.getByText(/aaaa1111 != .*cccc2222/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "demo-elements の typecheck を実行",
      }),
    ).toBeInTheDocument();
  });

  it("renders writableSettings warning banner, oldestRunningJobAgeMs, archive-retention check, and API Docs button", async () => {
    const onOpenApiExplorer = vi.fn();
    const onWritableChange = vi.fn();
    const report = makeDoctorReport({
      checks: [
        {
          id: "archive-retention",
          label: "Archive Retention",
          status: "warn",
          value: "stale",
          details: "Newest .dump older than 26h",
        },
        {
          id: "settings-recovery",
          label: "Settings Recovery",
          status: "warn",
          value: "1 backup",
        },
      ],
      runtime: makeRuntime({
        writableSettings: false,
        oldestRunningJobAgeMs: 42_000,
      }),
    });
    vi.spyOn(studioApi, "getDoctor").mockResolvedValue(report);
    vi.spyOn(studioApi, "listJobs").mockResolvedValue({ jobs: [] });

    render(
      <I18nProvider initialLocale="en">
        <DoctorTab
          activePackId="demo-elements"
          onPacksChanged={vi.fn()}
          onOpenApiExplorer={onOpenApiExplorer}
          onWritableSettingsChange={onWritableChange}
        />
      </I18nProvider>,
    );

    expect(
      await screen.findByText(
        UI_STRINGS["doctor.runtime.settings_readonly_hint"].en,
      ),
    ).toBeInTheDocument();
    expect(onWritableChange).toHaveBeenCalledWith(false);
    expect(screen.getByText("Archive Retention")).toBeInTheDocument();
    expect(screen.getByText("Settings Recovery")).toBeInTheDocument();
    expect(
      screen.getByText(
        UI_STRINGS["doctor.runtime.oldest_job_age"].en.replace(
          "{seconds}",
          "42",
        ),
      ),
    ).toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: UI_STRINGS["app.openapi_button"].en }),
    );
    expect(onOpenApiExplorer).toHaveBeenCalledTimes(1);
  });

  it("renders inline Re-stage on orphan rows, Copy Diagnostics JSON with fallback, and Wave 15 runtime telemetry pills", async () => {
    const user = userEvent.setup();
    const runTaskSpy = vi.spyOn(studioApi, "runDoctorTask").mockResolvedValue({
      jobId: "job-stage-1",
      task: "stage:packs",
      label: "Stage Packs",
      command: "node scripts/stage-packs.mjs",
      cwd: "/workspace",
      status: "running",
      exitCode: null,
      startedAt: "2026-01-01T00:00:00Z",
      output: "",
    });
    const report = makeDoctorReport({
      checks: [
        { id: "bad", label: "Broken Check", status: "error", value: "fail" },
      ],
      runtime: makeRuntime({
        mode: "workspace",
        hasNpm: true,
        hasPackageJson: true,
        cacheCounts: {
          cardFiles: 40,
          catalogIndexes: 3,
          authoringStores: 2,
          cardFileBytes: 5 * 1024 * 1024,
          distCaches: {
            distFreshness: 1,
            distContentSha256: 1,
            distStageSha256: 0,
          },
        },
        packMutex: { activeLocks: 1, waitingCount: 2 },
        truncatedJobs: 3,
        reapedOrphanJobs: 1,
      }),
    });
    report.packs[0] = {
      ...report.packs[0]!,
      stagingStatus: "stale",
      orphan: true,
    };
    vi.spyOn(studioApi, "getDoctor").mockResolvedValue(report);
    vi.spyOn(studioApi, "listJobs").mockResolvedValue({ jobs: [] });
    const writeTextSpy = vi
      .fn()
      .mockRejectedValueOnce(new Error("Clipboard denied"))
      .mockResolvedValueOnce(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeTextSpy },
    });

    render(
      <I18nProvider initialLocale="en">
        <DoctorTab activePackId="demo-elements" onPacksChanged={vi.fn()} />
      </I18nProvider>,
    );

    const errorPill = (await screen.findByText("ERROR")).closest(".pill");
    expect(errorPill).toHaveClass("error");

    expect(
      screen.getByText(/Card Cache: 5\.0 MB \(2 dist\)/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Pack Mutex: 1 active \/ 2 waiting/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Job Cleanup: 3 truncated \/ 1 reaped/),
    ).toBeInTheDocument();

    // Re-stage orphan row triggers stage:packs
    const restageBtn = screen.getByRole("button", {
      name: UI_STRINGS["doctor.matrix.restage_aria"].en.replace(
        "{packId}",
        "demo-elements",
      ),
    });
    await user.click(restageBtn);
    expect(runTaskSpy).toHaveBeenCalledWith("stage:packs", "demo-elements");

    // Copy Diagnostics JSON handles clipboard fallback cleanly then succeeds
    const copyBtn = screen.getByRole("button", {
      name: UI_STRINGS["doctor.copy_json_btn"].en,
    });
    await user.click(copyBtn);
    expect(writeTextSpy).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      UI_STRINGS["common.clipboard_unavailable"].en,
    );

    await user.click(copyBtn);
    expect(writeTextSpy).toHaveBeenCalledTimes(2);
    expect(
      screen.getByRole("button", { name: UI_STRINGS["common.copied"].en }),
    ).toBeInTheDocument();
  });
});
