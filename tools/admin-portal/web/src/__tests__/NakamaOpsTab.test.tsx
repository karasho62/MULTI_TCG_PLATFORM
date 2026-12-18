import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { NakamaStatusReport } from "../../../server/studio-types.js";
import { StudioApiError, studioApi } from "../api.js";
import { NakamaOpsTab } from "../components/NakamaOpsTab.js";
import { I18nProvider, UI_STRINGS } from "../i18n.js";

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
});
