import { useRef, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { JsonPreviewPanel } from "../components/JsonPreviewPanel.js";
import { I18nProvider, UI_STRINGS } from "../i18n.js";
import { useDialogFocus } from "../useDialogFocus.js";

function ModalWithJsonPreview({
  onClose,
  data,
}: {
  onClose: () => void;
  data: unknown;
}) {
  const modalRef = useRef<HTMLDivElement | null>(null);
  const [open] = useState(true);
  useDialogFocus({
    open,
    containerRef: modalRef,
    onEscape: onClose,
  });
  return (
    <div ref={modalRef} role="dialog" aria-modal="true" tabIndex={-1}>
      <JsonPreviewPanel data={data} label="Emit JSON" />
    </div>
  );
}

describe("JsonPreviewPanel", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("searches JSON, cycles Prev/Next matches outside role=region, and expands truncated previews", async () => {
    const user = userEvent.setup();
    const longFiller = "x".repeat(17_500);
    const payload = {
      packId: "demo-pack",
      headMarker: "alpha-hit",
      filler: longFiller,
      tailMarker: "alpha-hit-end",
    };

    render(
      <I18nProvider initialLocale="en">
        <JsonPreviewPanel data={payload} label="Pack Output" />
      </I18nProvider>,
    );

    const region = screen.getByRole("region", { name: "Pack Output" });
    const searchInput = screen.getByRole("searchbox", {
      name: UI_STRINGS["common.json.search_aria"].en,
    });

    // Search input and match controls live outside role="region"
    expect(region.contains(searchInput)).toBe(false);

    await user.type(searchInput, "alpha-hit");

    const status = screen.getByRole("status");
    expect(region.contains(status)).toBe(false);
    expect(status).toHaveTextContent("1 of 2");

    // Next navigates to second match beyond the initial 16 KB slice and expands visible text
    const nextBtn = screen.getByRole("button", {
      name: UI_STRINGS["common.json.next_match"].en,
    });
    expect(region.contains(nextBtn)).toBe(false);
    await user.click(nextBtn);
    expect(status).toHaveTextContent("2 of 2");
    expect(region).toHaveTextContent("alpha-hit-end");

    // Prev cycles back to 1 of 2
    await user.click(
      screen.getByRole("button", {
        name: UI_STRINGS["common.json.prev_match"].en,
      }),
    );
    expect(status).toHaveTextContent("1 of 2");

    // Unknown token announces 0 matches
    await user.clear(searchInput);
    await user.type(searchInput, "nonexistent-needle");
    expect(screen.getByRole("status")).toHaveTextContent(
      UI_STRINGS["common.json.no_matches"].en,
    );
  });

  it("clears non-empty search on Escape without closing parent dialog, and surfaces clipboard errors politely", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    const writeTextSpy = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new Error("Clipboard blocked"));

    render(
      <I18nProvider initialLocale="ja">
        <ModalWithJsonPreview
          onClose={onClose}
          data={{ packId: "demo-pack", actions: [1, 2] }}
        />
      </I18nProvider>,
    );

    const searchInput = screen.getByRole("searchbox", {
      name: UI_STRINGS["common.json.search_aria"].ja,
    });
    await user.type(searchInput, "demo");
    expect((searchInput as HTMLInputElement).value).toBe("demo");

    // First Escape clears search without invoking outer dialog onEscape
    await user.keyboard("{Escape}");
    expect((searchInput as HTMLInputElement).value).toBe("");
    expect(onClose).not.toHaveBeenCalled();

    // Second Escape with empty search closes the dialog via useDialogFocus
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);

    // Clipboard error triggers polite status outside role="region"
    await user.click(
      screen.getByRole("button", {
        name: `${UI_STRINGS["common.copy"].ja} JSON`,
      }),
    );
    expect(writeTextSpy).toHaveBeenCalledTimes(1);
    const region = screen.getByRole("region", { name: "Emit JSON" });
    const clipStatus = screen.getByRole("status");
    expect(region.contains(clipStatus)).toBe(false);
    expect(clipStatus).toHaveTextContent(
      UI_STRINGS["common.clipboard_unavailable"].ja,
    );

    // IME composing Escape does not clear search input
    await user.type(searchInput, "pack");
    fireEvent.keyDown(searchInput, { key: "Escape", keyCode: 229 });
    expect((searchInput as HTMLInputElement).value).toBe("pack");
  });
});
