import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { BoardTopologySpec, ZoneStateView } from "@tcg/platform-kernel";
import type { ReplayTimelineChunk } from "@tcg/platform-kernel/replay";
import type { NakamaStatusReport } from "../../../server/studio-types.js";
import { StudioApiError, studioApi } from "../api.js";
import { NakamaOpsTab } from "../components/NakamaOpsTab.js";
import { I18nProvider, UI_STRINGS } from "../i18n.js";

const MOCK_TOPOLOGY: BoardTopologySpec = {
  layoutMode: "1v1",
  cardZones: [
    {
      zoneId: "hand",
      label: { en: "Hand", ja: "手札", zh: "手牌" },
      owner: "seat",
      visibility: "owner_only",
      kind: "fan",
      anchor: "hand",
      ordered: true,
    },
    {
      zoneId: "temp_stack",
      label: { en: "Temp Stack", ja: "一時スタック", zh: "临时区" },
      owner: "seat",
      visibility: "public",
      kind: "stack",
      anchor: "shared_center",
      ordered: true,
    },
  ],
};

const handSeat0 = (count: number): ZoneStateView => ({
  zoneId: "hand",
  ownerScope: "seat",
  ownerSeat: 0,
  visibility: "owner_only",
  count,
  entities: [],
});

const tempSeat1: ZoneStateView = {
  zoneId: "temp_stack",
  ownerScope: "seat",
  ownerSeat: 1,
  visibility: "public",
  count: 1,
  entities: [],
};

const MOCK_DELTA_REPLAY_CHUNK: ReplayTimelineChunk = {
  totalFrames: 3,
  startStep: 0,
  nextStartStep: 3,
  truncated: false,
  topology: MOCK_TOPOLOGY,
  frames: [
    {
      stepIndex: 0,
      totalSteps: 3,
      action: null,
      projection: {
        protocolVersion: "1.0.0",
        schema: "tcg-projection-1",
        matchId: "m-w14-1",
        packId: "demo-elements",
        packVersion: "1.0.0",
        formatId: "demo-1v1",
        revision: 0,
        turnNumber: 1,
        phase: "main",
        viewer: { kind: "spectator" },
        seats: [
          { seatIndex: 0, playerId: "p0", eliminated: false },
          { seatIndex: 1, playerId: "p1", eliminated: false },
        ],
        turn: {
          activeSeats: [0],
          turnDirection: "clockwise",
          prioritySeats: [0],
        },
        topology: MOCK_TOPOLOGY,
        zones: [handSeat0(5), tempSeat1],
        combat: null,
        recentEvents: [],
        legalActions: null,
        gameOver: null,
      },
    },
  ],
  deltaFrames: [
    {
      stepIndex: 1,
      totalSteps: 3,
      action: null,
      revision: 1,
      turnNumber: 1,
      phase: "main",
      turn: {
        activeSeats: [0],
        turnDirection: "clockwise",
        prioritySeats: [0],
      },
      changedZones: [handSeat0(6)],
      combat: null,
      trackPositions: { life: { "0": 20, "1": 20 } },
      recentEvents: [],
      legalActions: null,
      gameOver: null,
      customFields: { customPhaseBadge: "draw_bonus" },
    },
    {
      stepIndex: 2,
      totalSteps: 3,
      action: null,
      revision: 2,
      turnNumber: 1,
      phase: "end",
      turn: {
        activeSeats: [0],
        turnDirection: "clockwise",
        prioritySeats: [0],
      },
      changedZones: [handSeat0(4)],
      removedZones: [
        { zoneId: "temp_stack", ownerScope: "seat", ownerSeat: 1 },
      ],
      combat: null,
      trackPositions: { life: { "0": 20, "1": 18 } },
      recentEvents: [],
      legalActions: null,
      gameOver: null,
    },
  ],
};

function makeOnlineStatus(
  overrides: Partial<NakamaStatusReport> = {},
): NakamaStatusReport {
  return {
    online: true,
    httpUrl: "http://127.0.0.1:7350",
    consoleUrl: "http://127.0.0.1:7351",
    checkedAt: "2026-01-01T00:00:00Z",
    packCount: 2,
    packRefs: ["demo-elements@0.1.0", "demo-tactics@0.1.0"],
    packs: [
      {
        packId: "demo-elements",
        packVersion: "0.1.0",
        formats: [{ formatId: "standard", seatCount: 2 }],
        presets: [{ id: "starter-alpha", formatIds: ["standard"] }],
      },
      {
        packId: "demo-tactics",
        packVersion: "0.1.0",
        formats: [{ formatId: "blitz", seatCount: 2 }],
        presets: [{ id: "vanguard-beta", formatIds: ["blitz"] }],
      },
    ],
    ...overrides,
  };
}

describe("NakamaOpsTab", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders external console link on host URLs and non-link pill for internal container hostnames", async () => {
    const getStatusSpy = vi
      .spyOn(studioApi, "getNakamaStatus")
      .mockResolvedValueOnce(
        makeOnlineStatus({ consoleUrl: "http://nakama:7351" }),
      )
      .mockResolvedValueOnce(
        makeOnlineStatus({ consoleUrl: "http://127.0.0.1:7351" }),
      );
    vi.spyOn(studioApi, "listNakamaReplays").mockResolvedValue({ replays: [] });

    render(
      <I18nProvider initialLocale="en">
        <NakamaOpsTab onStatusUpdated={vi.fn()} />
      </I18nProvider>,
    );

    const internalPillText = UI_STRINGS["nakama.console_internal"].en.replace(
      "{url}",
      "http://nakama:7351",
    );
    expect(await screen.findByText(internalPillText)).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: /nakama:7351/i }),
    ).not.toBeInTheDocument();

    const user = userEvent.setup();
    await user.click(
      screen.getByRole("button", { name: UI_STRINGS["common.refresh"].en }),
    );

    const externalLink = await screen.findByRole("link", {
      name: /127\.0\.0\.1:7351/,
    });
    expect(externalLink).toHaveAttribute("href", "http://127.0.0.1:7351");
    expect(getStatusSpy).toHaveBeenCalledTimes(2);
  });

  it("shows Retry on failed RPC actions and preserves selected pack/format/preset across transient offline refreshes", async () => {
    const user = userEvent.setup();
    const online = makeOnlineStatus();
    const offline: NakamaStatusReport = {
      online: false,
      httpUrl: "http://nakama:7350",
      consoleUrl: "http://nakama:7351",
      checkedAt: "2026-01-01T00:00:05Z",
      packCount: 0,
      packRefs: [],
      packs: [],
      error: "Connection refused",
    };

    const getStatusSpy = vi
      .spyOn(studioApi, "getNakamaStatus")
      .mockResolvedValueOnce(online)
      .mockResolvedValueOnce(offline)
      .mockResolvedValueOnce(online);
    vi.spyOn(studioApi, "listNakamaReplays").mockResolvedValue({ replays: [] });
    const createRoomSpy = vi
      .spyOn(studioApi, "createNakamaRoom")
      .mockRejectedValueOnce(
        new StudioApiError({
          status: 502,
          code: "NAKAMA_UNREACHABLE",
          message: "Timed out creating room",
        }),
      )
      .mockResolvedValueOnce({ roomCode: "ROOM42" });

    render(
      <I18nProvider initialLocale="en">
        <NakamaOpsTab onStatusUpdated={vi.fn()} onOpenSettings={vi.fn()} />
      </I18nProvider>,
    );

    const packSelect = (await screen.findByLabelText(
      "Mounted Pack",
    )) as HTMLSelectElement;
    await user.selectOptions(packSelect, "demo-tactics");
    const formatSelect = screen.getByLabelText("Format") as HTMLSelectElement;
    const presetSelect = screen.getByLabelText(
      "Host Preset Deck",
    ) as HTMLSelectElement;
    expect(packSelect.value).toBe("demo-tactics");
    expect(formatSelect.value).toBe("blitz");
    expect(presetSelect.value).toBe("vanguard-beta");

    // Failed RPC opens ErrorBanner with Retry; clicking Retry re-runs createNakamaRoom
    await user.click(
      screen.getByRole("button", { name: "Launch HOTSEAT Room" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("[NAKAMA_UNREACHABLE]");

    await user.click(within(alert).getByRole("button", { name: "Retry" }));
    expect(await screen.findByText("ROOM42")).toBeInTheDocument();
    expect(createRoomSpy).toHaveBeenCalledTimes(2);

    // Transient offline refresh then recovery retains user-chosen pack/format/preset
    await user.click(
      screen.getByRole("button", { name: UI_STRINGS["common.refresh"].en }),
    );
    expect(
      await screen.findByText(
        UI_STRINGS["nakama.offline_hint"].en.replace(
          "{url}",
          "http://nakama:7350",
        ),
      ),
    ).toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["nakama.retry_connection"].en,
      }),
    );
    await waitFor(() => expect(getStatusSpy).toHaveBeenCalledTimes(3));
    expect(
      (screen.getByLabelText("Mounted Pack") as HTMLSelectElement).value,
    ).toBe("demo-tactics");
    expect((screen.getByLabelText("Format") as HTMLSelectElement).value).toBe(
      "blitz",
    );
    expect(
      (screen.getByLabelText("Host Preset Deck") as HTMLSelectElement).value,
    ).toBe("vanguard-beta");
  });

  it("renders Japanese labels, scrolls replay rows on keyboard navigation, and preserves latest pack selection across errorRetry", async () => {
    const user = userEvent.setup();
    const online = makeOnlineStatus();
    const getStatusSpy = vi
      .spyOn(studioApi, "getNakamaStatus")
      .mockResolvedValueOnce(online)
      .mockRejectedValueOnce(
        new StudioApiError({
          status: 503,
          code: "NAKAMA_UNREACHABLE",
          message: "Temporary glitch",
        }),
      )
      .mockResolvedValueOnce(online);
    vi.spyOn(studioApi, "listNakamaReplays").mockResolvedValue({
      replays: [
        {
          replayId: "rep-1",
          packId: "demo-elements",
          formatId: "standard",
          actionCount: 4,
        },
        {
          replayId: "rep-2",
          packId: "demo-tactics",
          formatId: "blitz",
          actionCount: 7,
        },
      ],
    });

    render(
      <I18nProvider initialLocale="ja">
        <NakamaOpsTab onStatusUpdated={vi.fn()} />
      </I18nProvider>,
    );

    expect(
      await screen.findByText(UI_STRINGS["nakama.title"].ja),
    ).toBeInTheDocument();
    const jaPackSelect = screen.getByLabelText(
      UI_STRINGS["nakama.launcher.pack"].ja,
    ) as HTMLSelectElement;
    await user.selectOptions(jaPackSelect, "demo-tactics");
    expect(jaPackSelect.value).toBe("demo-tactics");

    // ArrowDown on replay row calls scrollIntoView
    const repRow1 = await screen.findByRole("row", { name: /rep-1/ });
    repRow1.focus();
    const scrollSpy = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    repRow1.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }),
    );
    expect(scrollSpy).toHaveBeenCalledWith({ block: "nearest" });

    // Failed refresh exposes Retry via ErrorBanner, and retry retains demo-tactics
    await user.click(
      screen.getByRole("button", { name: UI_STRINGS["common.refresh"].ja }),
    );
    const alert = await screen.findByRole("alert");
    await user.click(
      within(alert).getByRole("button", {
        name: UI_STRINGS["common.retry"].ja,
      }),
    );
    await waitFor(() => expect(getStatusSpy).toHaveBeenCalledTimes(3));
    expect(jaPackSelect.value).toBe("demo-tactics");
  });

  it("filters replays by pack/format and guards replay deletion with accessible alertdialog", async () => {
    const user = userEvent.setup();
    vi.spyOn(studioApi, "getNakamaStatus").mockResolvedValue(
      makeOnlineStatus(),
    );
    const listReplaysSpy = vi
      .spyOn(studioApi, "listNakamaReplays")
      .mockResolvedValue({
        replays: [
          {
            replayId: "rep-1",
            packId: "demo-elements",
            formatId: "standard",
            actionCount: 4,
          },
          {
            replayId: "rep-2",
            packId: "demo-tactics",
            formatId: "blitz",
            actionCount: 9,
          },
        ],
      });
    vi.spyOn(studioApi, "getNakamaReplay").mockResolvedValue({
      replayId: "rep-1",
      packId: "demo-elements",
      actions: [],
    });
    const deleteReplaySpy = vi
      .spyOn(studioApi, "deleteNakamaReplay")
      .mockResolvedValue({ deleted: true, replayId: "rep-1" });

    render(
      <I18nProvider initialLocale="en">
        <NakamaOpsTab onStatusUpdated={vi.fn()} />
      </I18nProvider>,
    );

    const packFilter = await screen.findByLabelText(
      UI_STRINGS["nakama.replays.filter_pack_aria"].en,
    );
    await user.selectOptions(packFilter, "demo-tactics");
    expect(listReplaysSpy).toHaveBeenLastCalledWith(
      { packId: "demo-tactics" },
      expect.any(AbortSignal),
    );

    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["nakama.replays.reset_filters"].en,
      }),
    );
    expect(listReplaysSpy).toHaveBeenLastCalledWith(
      {},
      expect.any(AbortSignal),
    );

    // Inspect rep-1 so deleting it also clears matching selectedReplay preview
    await user.click(
      screen.getByRole("button", {
        name: `${UI_STRINGS["nakama.replays.inspect_btn"].en} rep-1`,
      }),
    );
    await screen.findByText(/"replayId": "rep-1"/);

    // Click Delete on rep-1 -> alertdialog Cancel returns focus without deleting
    const delBtn = screen.getByRole("button", {
      name: "Delete replay rep-1",
    });
    await user.click(delBtn);
    const confirmDialog = screen.getByRole("alertdialog");
    expect(confirmDialog).toHaveTextContent("rep-1");

    await user.click(
      within(confirmDialog).getByRole("button", {
        name: UI_STRINGS["common.cancel"].en,
      }),
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(deleteReplaySpy).not.toHaveBeenCalled();
    expect(delBtn).toHaveFocus();

    // Confirm Delete calls API, removes rep-1, resets selectedReplay, advances focus
    await user.click(delBtn);
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: UI_STRINGS["nakama.replays.delete_confirm_btn"].en,
      }),
    );
    await waitFor(() => {
      expect(deleteReplaySpy).toHaveBeenCalledWith(
        "rep-1",
        expect.any(AbortSignal),
      );
    });
    expect(
      screen.queryByRole("row", { name: /rep-1/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(UI_STRINGS["nakama.replays.empty_json"].en),
    ).toBeInTheDocument();
    expect(screen.getByRole("row", { name: /rep-2/ })).toHaveFocus();
  });

  it("renders runtime metrics/caches strip, supports Recover Series, outcome/time filters, and <=25 batch replay delete", async () => {
    const user = userEvent.setup();
    vi.spyOn(studioApi, "getNakamaStatus").mockResolvedValue(
      makeOnlineStatus({
        caches: {
          packCacheCount: 2,
          packCacheMax: 16,
          packCacheEvictions: 0,
          checkpointCacheCount: 3,
          checkpointCacheMax: 64,
        },
        metrics: {
          activeMatches: 2,
          syncRateLimited: 2,
          matchesInitialized: 14,
          matchesCompleted: 12,
          matchLoopMaxMs: 8.5,
          waitingTimeoutForfeits: 1,
          replaySaveFailures: 0,
          seriesReportFailures: 0,
          casRetries: 3,
          staleLaunchRecoveries: 1,
          seriesRestartRecoveries: 2,
          packCacheHits: 40,
          packCacheMisses: 2,
          packs: { "demo-elements": { loaded: true, loadCount: 1 } },
        },
      }),
    );

    const manyReplays = Array.from({ length: 26 }, (_, i) => ({
      replayId: `rep-${String(i + 1).padStart(2, "0")}`,
      packId: "demo-elements",
      formatId: "standard",
      actionCount: i + 1,
    }));
    const listReplaysSpy = vi
      .spyOn(studioApi, "listNakamaReplays")
      .mockResolvedValue({ replays: manyReplays });
    const recoverSeriesSpy = vi
      .spyOn(studioApi, "recoverNakamaSeries")
      .mockResolvedValue({ seriesCode: "SER-100", status: "recovered" });
    const batchDeleteSpy = vi
      .spyOn(studioApi, "deleteNakamaReplaysBatch")
      .mockResolvedValue({
        deletedIds: ["rep-01", "rep-02"],
        missingIds: [],
      });

    render(
      <I18nProvider initialLocale="en">
        <NakamaOpsTab onStatusUpdated={vi.fn()} />
      </I18nProvider>,
    );

    // 1. Runtime metrics strip displays Wave 12 telemetry & cache counters
    const metricsRegion = await screen.findByRole("region", {
      name: UI_STRINGS["nakama.metrics.strip_aria"].en,
    });
    expect(metricsRegion).toHaveTextContent("Active Matches: 2");
    expect(metricsRegion).toHaveTextContent("Matches: 14 init / 12 done");
    expect(metricsRegion).toHaveTextContent("Loop Max: 8.5 ms");
    expect(metricsRegion).toHaveTextContent("Forfeits: 1");
    expect(metricsRegion).toHaveTextContent("Recoveries: 1 launch / 2 restart");
    expect(metricsRegion).toHaveTextContent("Pack Cache H/M: 40/2");
    expect(metricsRegion).toHaveTextContent("Packs Cached: 2/16 (evict 0)");
    expect(metricsRegion).toHaveTextContent("Checkpoints: 3/64");

    // 2. Recover Series invokes POST /api/nakama/series/:code/recover
    const seriesInput = screen.getByLabelText(
      UI_STRINGS["nakama.inspector.series_aria"].en,
    );
    fireEvent.change(seriesInput, { target: { value: "SER-100" } });
    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["nakama.inspector.recover_series"].en,
      }),
    );
    await waitFor(() => {
      expect(recoverSeriesSpy).toHaveBeenCalledWith(
        "SER-100",
        expect.any(AbortSignal),
      );
    });
    expect(screen.getByText(/"status": "recovered"/)).toBeInTheDocument();

    // 3. Outcome & since/until filters + invalid range guard + Reset
    const outcomeSelect = screen.getByLabelText(
      UI_STRINGS["nakama.replays.filter_outcome_aria"].en,
    );
    await user.selectOptions(outcomeSelect, "win");
    expect(listReplaysSpy).toHaveBeenLastCalledWith(
      { outcome: "win" },
      expect.any(AbortSignal),
    );

    const sinceInput = screen.getByLabelText(
      UI_STRINGS["nakama.replays.filter_since_aria"].en,
    );
    const untilInput = screen.getByLabelText(
      UI_STRINGS["nakama.replays.filter_until_aria"].en,
    );
    fireEvent.change(sinceInput, { target: { value: "2026-01-01T00:00" } });
    fireEvent.change(untilInput, { target: { value: "2026-01-02T00:00" } });
    expect(listReplaysSpy).toHaveBeenLastCalledWith(
      {
        outcome: "win",
        sinceMs: Date.parse("2026-01-01T00:00"),
        untilMs: Date.parse("2026-01-02T00:00"),
      },
      expect.any(AbortSignal),
    );

    const callsBeforeInvalid = listReplaysSpy.mock.calls.length;
    fireEvent.change(sinceInput, { target: { value: "2026-01-03T00:00" } });
    expect(
      screen.getByText(UI_STRINGS["nakama.replays.invalid_time_range"].en),
    ).toBeInTheDocument();
    expect(listReplaysSpy).toHaveBeenCalledTimes(callsBeforeInvalid);

    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["nakama.replays.reset_filters"].en,
      }),
    );
    expect(listReplaysSpy).toHaveBeenLastCalledWith(
      {},
      expect.any(AbortSignal),
    );

    // 4. Multi-select <= 25 cap enforcement + batch delete alertdialog
    await user.click(
      screen.getByRole("button", {
        name: "Select Visible (max 25)",
      }),
    );
    expect(screen.getByText("25 / 25 selected")).toBeInTheDocument();
    expect(
      screen.getByText("Max 25 replays per batch delete reached."),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("checkbox", {
        name: "Select replay rep-26 for batch delete",
      }),
    ).toBeDisabled();

    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["nakama.replays.clear_selection"].en,
      }),
    );
    expect(screen.getByText("0 / 25 selected")).toBeInTheDocument();

    await user.click(
      screen.getByRole("checkbox", {
        name: "Select replay rep-01 for batch delete",
      }),
    );
    await user.click(
      screen.getByRole("checkbox", {
        name: "Select replay rep-02 for batch delete",
      }),
    );
    const batchBtn = screen.getByRole("button", {
      name: "Delete Selected (2)",
    });
    await user.click(batchBtn);
    const alertDialog = screen.getByRole("alertdialog");
    expect(alertDialog).toHaveTextContent(
      "Permanently delete 2 selected replay(s)?",
    );

    // Escape closes alertdialog and restores focus to Delete Selected button
    fireEvent.keyDown(alertDialog, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(batchBtn).toHaveFocus();

    // Confirm Batch Delete invokes API and removes selected rows
    await user.click(batchBtn);
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: UI_STRINGS["nakama.replays.batch_delete_confirm_btn"].en,
      }),
    );
    await waitFor(() => {
      expect(batchDeleteSpy).toHaveBeenCalledWith(
        ["rep-01", "rep-02"],
        expect.any(AbortSignal),
      );
    });
    expect(
      screen.queryByRole("row", { name: /rep-01/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("row", { name: /rep-02/ }),
    ).not.toBeInTheDocument();
    expect(screen.getByText("0 / 25 selected")).toBeInTheDocument();
  }, 15_000);

  it("renders Wave 13 telemetry pills, supports prune-rooms/prune-replays alertdialogs, and keyboard ArrowUp/Home/End/Escape + last-row delete focus", async () => {
    const user = userEvent.setup();
    vi.spyOn(studioApi, "getNakamaStatus").mockResolvedValue(
      makeOnlineStatus({
        caches: {
          packCacheCount: 2,
          packCacheMax: 16,
          packCacheEvictions: 1,
          checkpointCacheCount: 3,
          checkpointCacheMax: 64,
          checkpointCacheHits: 19,
          checkpointCacheMisses: 4,
          checkpointCacheEvictions: 2,
        },
        metrics: {
          activeMatches: 1,
          syncRateLimited: 0,
          matchesInitialized: 5,
          matchesCompleted: 4,
          matchLoopMaxMs: 6.2,
          matchLoopCount: 20,
          matchLoopTotalMs: 25,
          waitingTimeoutForfeits: 0,
          replaySaveFailures: 0,
          seriesReportFailures: 0,
          casRetries: 0,
          staleLaunchRecoveries: 0,
          seriesRestartRecoveries: 0,
          emptyAbandonedCloses: 3,
          watchdogTerminations: 1,
          opsRoomsPruned: 7,
          opsSeriesPruned: 2,
          packCacheHits: 12,
          packCacheMisses: 1,
          packHotReloads: 4,
          packReloadFailures: 1,
          packs: {
            "demo-elements": {
              loaded: true,
              loadCount: 2,
              contentSha256: "deadbeefcafebabe",
            },
          },
        },
      }),
    );
    vi.spyOn(studioApi, "listNakamaReplays").mockResolvedValue({
      replays: [
        {
          replayId: "rep-a",
          packId: "demo-elements",
          formatId: "standard",
          actionCount: 4,
        },
        {
          replayId: "rep-b",
          packId: "demo-elements",
          formatId: "standard",
          actionCount: 6,
        },
      ],
    });
    vi.spyOn(studioApi, "getNakamaReplay").mockResolvedValue({
      replayId: "rep-a",
      actions: [],
    });
    vi.spyOn(studioApi, "deleteNakamaReplay").mockResolvedValue({
      deleted: true,
      replayId: "rep-b",
    });
    const pruneRoomsSpy = vi
      .spyOn(studioApi, "pruneNakamaRooms")
      .mockResolvedValue({ deletedRooms: 4, deletedSeries: 1, scanned: 9 });
    const pruneReplaysSpy = vi
      .spyOn(studioApi, "pruneNakamaReplays")
      .mockResolvedValue({ deletedReplays: 3, scanned: 12 });

    render(
      <I18nProvider initialLocale="en">
        <NakamaOpsTab onStatusUpdated={vi.fn()} />
      </I18nProvider>,
    );

    const metricsRegion = await screen.findByRole("region", {
      name: UI_STRINGS["nakama.metrics.strip_aria"].en,
    });
    expect(metricsRegion).toHaveTextContent("Loop Avg: 1.25 ms (20 ticks)");
    expect(metricsRegion).toHaveTextContent("Hot Reloads: 4 (fail 1)");
    expect(metricsRegion).toHaveTextContent("Abandons: 3 · Watchdogs: 1");
    expect(metricsRegion).toHaveTextContent("Pruned: 7 rooms / 2 series");
    expect(metricsRegion).toHaveTextContent("Checkpoint H/M/E: 19/4/2");
    expect(
      screen.getByRole("button", { name: "Inspect demo-elements" }),
    ).toHaveTextContent("deadbeef");

    // Prune Stale Rooms & Prune Orphan Replays alertdialogs
    const pruneRoomsBtn = screen.getByRole("button", {
      name: UI_STRINGS["nakama.ops.prune_rooms_btn"].en,
    });
    await user.click(pruneRoomsBtn);
    const roomsDialog = screen.getByRole("alertdialog");
    fireEvent.keyDown(roomsDialog, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(pruneRoomsBtn).toHaveFocus();

    await user.click(pruneRoomsBtn);
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: UI_STRINGS["nakama.ops.prune_rooms_btn"].en,
      }),
    );
    await waitFor(() => {
      expect(pruneRoomsSpy).toHaveBeenCalledWith(
        { maxDeletes: 100 },
        expect.any(AbortSignal),
      );
    });

    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["nakama.ops.prune_replays_btn"].en,
      }),
    );
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: UI_STRINGS["nakama.ops.prune_replays_btn"].en,
      }),
    );
    await waitFor(() => {
      expect(pruneReplaysSpy).toHaveBeenCalledWith(
        { maxDeletes: 100 },
        expect.any(AbortSignal),
      );
    });

    // Keyboard End -> ArrowUp -> Home -> Enter inspect on replay rows
    const rowA = screen.getByRole("row", { name: /rep-a/ });
    const rowB = screen.getByRole("row", { name: /rep-b/ });
    rowA.focus();
    fireEvent.keyDown(rowA, { key: "End" });
    expect(rowB).toHaveFocus();
    fireEvent.keyDown(rowB, { key: "ArrowUp" });
    expect(rowA).toHaveFocus();
    fireEvent.keyDown(rowA, { key: "Enter" });
    await screen.findByText(/"replayId": "rep-a"/);

    // Escape on single-row delete alertdialog returns focus to trigger; deleting last replay focuses Reload
    const delA = screen.getByRole("button", { name: "Delete replay rep-a" });
    await user.click(delA);
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(delA).toHaveFocus();

    await user.click(
      screen.getByRole("button", { name: "Delete replay rep-a" }),
    );
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: UI_STRINGS["nakama.replays.delete_confirm_btn"].en,
      }),
    );
    await user.click(
      screen.getByRole("button", { name: "Delete replay rep-b" }),
    );
    await user.click(
      within(screen.getByRole("alertdialog")).getByRole("button", {
        name: UI_STRINGS["nakama.replays.delete_confirm_btn"].en,
      }),
    );
    await waitFor(() => {
      expect(
        screen.getByRole("button", {
          name: UI_STRINGS["nakama.replays.reload"].en,
        }),
      ).toHaveFocus();
    });
  }, 15_000);

  it("hydrates deltaEncode replay chunks in ReplayTimelineScrubber, handles IME & offline JSON import, and renders series finishedReason pills", async () => {
    const user = userEvent.setup();
    vi.spyOn(studioApi, "getNakamaStatus").mockResolvedValue(
      makeOnlineStatus(),
    );
    vi.spyOn(studioApi, "listNakamaReplays").mockResolvedValue({
      replays: [
        {
          replayId: "rep-delta-1",
          packId: "demo-elements",
          formatId: "demo-1v1",
          actionCount: 2,
        },
      ],
    });
    vi.spyOn(studioApi, "getNakamaReplay").mockResolvedValue({
      replayId: "rep-delta-1",
      packId: "demo-elements",
    });
    const framesSpy = vi
      .spyOn(studioApi, "getNakamaReplayFrames")
      .mockResolvedValue(MOCK_DELTA_REPLAY_CHUNK);
    vi.spyOn(studioApi, "getNakamaSeries").mockResolvedValue({
      seriesCode: "SER-9",
      boards: [
        { boardIndex: 0, finishedReason: "clock_timeout:turn" },
        { boardIndex: 1, finishedReason: "clock_timeout:decision" },
        { boardIndex: 2, finishedReason: "waiting_timeout_forfeit" },
        { boardIndex: 3, finishedReason: "watchdog_max_lifetime" },
        { boardIndex: 4, finishedReason: "abandoned" },
        { boardIndex: 5, finishedReason: "ko" },
      ],
    });

    render(
      <I18nProvider initialLocale="en">
        <NakamaOpsTab onStatusUpdated={vi.fn()} />
      </I18nProvider>,
    );

    // Wait for initial status + replays list load before inspecting series (runAction aborts in-flight list)
    const inspectBtn = await screen.findByRole("button", {
      name: `${UI_STRINGS["nakama.replays.inspect_btn"].en} rep-delta-1`,
    });

    // Inspect series and verify finishedReason pill localization & clock_timeout prefix matching
    const seriesInput = screen.getByLabelText(
      UI_STRINGS["nakama.inspector.series_aria"].en,
    );
    await user.type(seriesInput, "SER-9");
    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["nakama.inspector.inspect_series"].en,
      }),
    );
    expect(
      await screen.findByText(/Clock Timeout \(clock_timeout:turn\)/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Clock Timeout \(clock_timeout:decision\)/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Waiting Forfeit \(waiting_timeout_forfeit\)/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Match Lifetime Limit \(watchdog_max_lifetime\)/),
    ).toBeInTheDocument();
    expect(screen.getByText(/Abandoned \(abandoned\)/)).toBeInTheDocument();
    expect(screen.getByText(/Knockout \(ko\)/)).toBeInTheDocument();

    // Inspect replay and load delta frames
    await user.click(inspectBtn);
    await user.selectOptions(
      screen.getByLabelText(UI_STRINGS["nakama.replays.viewer_kind_label"].en),
      "seat",
    );
    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["nakama.replays.fetch_frames"].en,
      }),
    );
    await waitFor(() => {
      expect(framesSpy).toHaveBeenCalledWith(
        "rep-delta-1",
        expect.objectContaining({
          deltaEncode: true,
          compactTopology: true,
          viewerKind: "seat",
          viewerSeat: 0,
        }),
        expect.any(AbortSignal),
      );
    });

    const scrubberRegion = screen.getByRole("region", {
      name: UI_STRINGS["nakama.replays.scrubber_title"].en,
    });
    expect(scrubberRegion).toHaveTextContent("Step 1 / 3");
    expect(
      within(scrubberRegion).getByText(
        UI_STRINGS["nakama.replays.non_delta_hint"].en,
      ),
    ).toBeInTheDocument();

    // IME composition keyCode 229 is ignored; real Next Step / ArrowRight advances cleanly
    fireEvent.keyDown(scrubberRegion, { key: "ArrowRight", keyCode: 229 });
    expect(scrubberRegion).toHaveTextContent("Step 1 / 3");

    await user.click(
      within(scrubberRegion).getByRole("button", {
        name: UI_STRINGS["nakama.replays.next_step"].en,
      }),
    );
    expect(scrubberRegion).toHaveTextContent("Step 2 / 3");
    expect(scrubberRegion).toHaveTextContent("hand (seat #0)");

    // Step 3 shows removedZones temp_stack (seat #1) and Raw Delta toggle
    await user.click(
      within(scrubberRegion).getByRole("button", {
        name: UI_STRINGS["nakama.replays.next_step"].en,
      }),
    );
    expect(scrubberRegion).toHaveTextContent("Step 3 / 3");
    expect(scrubberRegion).toHaveTextContent("temp_stack (seat #1)");

    const rawToggle = within(scrubberRegion).getByRole("button", {
      name: UI_STRINGS["nakama.replays.raw_delta_toggle"].en,
    });
    await user.click(rawToggle);
    expect(rawToggle).toHaveAttribute("aria-pressed", "true");
    expect(scrubberRegion).toHaveTextContent(/"changedZones"/);

    // Offline JSON import rejects malformed payload and accepts valid chunk in ja/zh
    const importBox = within(scrubberRegion).getByLabelText(
      UI_STRINGS["nakama.replays.import_chunk_json"].en,
    );
    await user.click(importBox);
    fireEvent.change(importBox, { target: { value: '{"bad":true}' } });
    await user.click(
      within(scrubberRegion).getByRole("button", {
        name: UI_STRINGS["nakama.replays.import_chunk_json"].en,
      }),
    );
    expect(
      within(scrubberRegion).getByText(
        UI_STRINGS["nakama.replays.import_chunk_invalid"].en,
      ),
    ).toBeInTheDocument();

    fireEvent.change(importBox, {
      target: {
        value: JSON.stringify({
          ...MOCK_DELTA_REPLAY_CHUNK,
          truncated: true,
          nextStartStep: 3,
        }),
      },
    });
    await user.click(
      within(scrubberRegion).getByRole("button", {
        name: UI_STRINGS["nakama.replays.import_chunk_json"].en,
      }),
    );
    expect(scrubberRegion).toHaveTextContent("Step 1 / 3");
    expect(scrubberRegion).toHaveTextContent("nextStartStep: 3");
  });
});
