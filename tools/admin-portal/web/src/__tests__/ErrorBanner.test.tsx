import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StudioApiError } from "../api.js";
import { ErrorBanner } from "../components/ErrorBanner.js";
import { ERROR_MESSAGES, I18nProvider, UI_STRINGS } from "../i18n.js";

describe("ErrorBanner", () => {
  it("renders ok/warn banners as status and error banners as alert", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    const { rerender, unmount } = render(
      <I18nProvider initialLocale="en">
        <ErrorBanner
          banner={{ kind: "ok", text: "Saved changes." }}
          onDismiss={onDismiss}
        />
      </I18nProvider>,
    );

    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("Saved changes.");
    await user.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(onDismiss).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider initialLocale="en">
        <ErrorBanner
          banner={{ kind: "error", text: "Something failed" }}
          onDismiss={onDismiss}
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Something failed");
  });

  it("localizes StudioApiError messages and truncates details to 8 items", () => {
    const details = Array.from({ length: 10 }, (_, idx) => ({
      field: `field_${idx}`,
      message: `Detail ${idx}`,
    }));
    const err = new StudioApiError({
      status: 400,
      code: "VALIDATION_ERROR",
      message: "Raw validation error",
      details,
    });

    render(
      <I18nProvider initialLocale="ja">
        <ErrorBanner
          banner={{ kind: "error", text: "fallback", error: err }}
          onDismiss={vi.fn()}
        />
      </I18nProvider>,
    );

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(
      `[VALIDATION_ERROR] ${ERROR_MESSAGES.VALIDATION_ERROR.ja}`,
    );
    const items = screen.getAllByRole("listitem");
    expect(items).toHaveLength(8);
    expect(items[0]).toHaveTextContent("field_0: Detail 0");
  });

  it("renders conflict, untrusted, LLM, and retry recovery actions", async () => {
    const user = userEvent.setup();
    const onDismiss = vi.fn();
    const onReloadDrafts = vi.fn();
    const onTrustPack = vi.fn();
    const onOpenSettings = vi.fn();
    const onRetry = vi.fn();

    const { rerender, unmount } = render(
      <I18nProvider initialLocale="en">
        <ErrorBanner
          banner={{
            kind: "error",
            text: "conflict",
            error: new StudioApiError({
              status: 409,
              code: "REVISION_CONFLICT",
              message: "conflict",
            }),
          }}
          onDismiss={onDismiss}
          onReloadDrafts={onReloadDrafts}
        />
      </I18nProvider>,
    );

    await user.click(
      screen.getByRole("button", { name: "Reload Latest Drafts" }),
    );
    expect(onReloadDrafts).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider initialLocale="en">
        <ErrorBanner
          banner={{
            kind: "error",
            text: "untrusted",
            error: new StudioApiError({
              status: 403,
              code: "PACK_NOT_TRUSTED",
              message: "untrusted",
            }),
          }}
          onDismiss={onDismiss}
          onTrustPack={onTrustPack}
        />
      </I18nProvider>,
    );
    await user.click(
      screen.getByRole("button", { name: "Trust Pack Scripts" }),
    );
    expect(onTrustPack).toHaveBeenCalledTimes(1);

    unmount();
    render(
      <I18nProvider initialLocale="zh">
        <ErrorBanner
          banner={{
            kind: "error",
            text: "nakama",
            error: new StudioApiError({
              status: 502,
              code: "NAKAMA_UNREACHABLE",
              message: "unreachable",
            }),
          }}
          onDismiss={onDismiss}
          onOpenSettings={onOpenSettings}
          onRetry={onRetry}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      `[NAKAMA_UNREACHABLE] ${ERROR_MESSAGES.NAKAMA_UNREACHABLE.zh}`,
    );
    await user.click(screen.getByRole("button", { name: "打开设置" }));
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("narrows untrusted CTA away from READ_ONLY_PACK/CSRF and keeps Open Settings for service errors only", async () => {
    const user = userEvent.setup();
    const onTrustPack = vi.fn();
    const onOpenSettings = vi.fn();
    const onRetry = vi.fn();

    const { rerender, unmount } = render(
      <I18nProvider initialLocale="en">
        <ErrorBanner
          banner={{
            kind: "error",
            text: "read only",
            error: new StudioApiError({
              status: 403,
              code: "READ_ONLY_PACK",
              message: "read only",
            }),
          }}
          onDismiss={vi.fn()}
          onTrustPack={onTrustPack}
          onOpenSettings={onOpenSettings}
          onRetry={onRetry}
        />
      </I18nProvider>,
    );

    expect(
      screen.queryByRole("button", { name: "Trust Pack Scripts" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Open Settings" }),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <ErrorBanner
          banner={{
            kind: "error",
            text: "csrf rejected",
            error: new StudioApiError({
              status: 403,
              code: "CSRF_ORIGIN_REJECTED",
              message: "csrf rejected",
            }),
          }}
          onDismiss={vi.fn()}
          onTrustPack={onTrustPack}
        />
      </I18nProvider>,
    );
    expect(
      screen.queryByRole("button", { name: "Trust Pack Scripts" }),
    ).not.toBeInTheDocument();

    rerender(
      <I18nProvider initialLocale="en">
        <ErrorBanner
          banner={{
            kind: "error",
            text: "timeout",
            error: new StudioApiError({
              status: 408,
              code: "REQUEST_TIMEOUT",
              message: "timed out",
            }),
          }}
          onDismiss={vi.fn()}
          onOpenSettings={onOpenSettings}
          onRetry={onRetry}
        />
      </I18nProvider>,
    );

    expect(
      screen.queryByRole("button", { name: "Open Settings" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    rerender(
      <I18nProvider initialLocale="en">
        <ErrorBanner
          banner={{
            kind: "error",
            text: "rate limited",
            error: new StudioApiError({
              status: 429,
              code: "LLM_RATE_LIMITED",
              message: "rate limited",
              details: [
                { field: "retryAfterSec", code: "RETRY_AFTER", message: "5" },
              ],
            }),
          }}
          onDismiss={vi.fn()}
          onOpenSettings={onOpenSettings}
          onRetry={onRetry}
        />
      </I18nProvider>,
    );

    const rateAlert = screen.getByRole("alert");
    expect(rateAlert).toHaveTextContent("[LLM_RATE_LIMITED]");
    expect(rateAlert).toHaveTextContent("Rate limited; retry after 5s.");
    expect(
      within(rateAlert).queryByRole("button", { name: "Open Settings" }),
    ).not.toBeInTheDocument();
    await user.click(within(rateAlert).getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(2);

    unmount();
    render(
      <I18nProvider initialLocale="ja">
        <ErrorBanner
          banner={{
            kind: "error",
            text: "circuit open",
            error: new StudioApiError({
              status: 503,
              code: "LLM_CIRCUIT_OPEN",
              message: "circuit open",
              details: [
                { field: "retryAfterSec", code: "RETRY_AFTER", message: "30" },
              ],
            }),
          }}
          onDismiss={vi.fn()}
          onOpenSettings={onOpenSettings}
          onRetry={onRetry}
        />
      </I18nProvider>,
    );

    const circuitAlert = screen.getByRole("alert");
    expect(circuitAlert).toHaveTextContent("[LLM_CIRCUIT_OPEN]");
    expect(circuitAlert).toHaveTextContent(
      UI_STRINGS["err.circuit_open_hint"].ja.replace("{seconds}", "30"),
    );
    expect(
      within(circuitAlert).queryByRole("button", {
        name: UI_STRINGS["err.cta.open_settings"].ja,
      }),
    ).not.toBeInTheDocument();
    await user.click(
      within(circuitAlert).getByRole("button", {
        name: UI_STRINGS["common.retry"].ja,
      }),
    );
    expect(onRetry).toHaveBeenCalledTimes(3);
  });

  it("excludes FORBIDDEN and SERIES_ALREADY_STARTED from trust/conflict CTAs and handles RATE_LIMITED cooldown", () => {
    const onTrustPackFn = vi.fn();
    const onReloadDraftsFn = vi.fn();
    const onOpenSettingsFn = vi.fn();
    const onRetryFn = vi.fn();
    render(
      <I18nProvider initialLocale="en">
        <div className="stack">
          <ErrorBanner
            banner={{
              kind: "error",
              text: "forbidden",
              error: new StudioApiError({
                status: 403,
                code: "FORBIDDEN",
                message: "forbidden",
              }),
            }}
            onDismiss={vi.fn()}
            onTrustPack={onTrustPackFn}
          />
          <ErrorBanner
            banner={{
              kind: "error",
              text: "series already started",
              error: new StudioApiError({
                status: 409,
                code: "SERIES_ALREADY_STARTED",
                message: "series already started",
              }),
            }}
            onDismiss={vi.fn()}
            onReloadDrafts={onReloadDraftsFn}
          />
          <ErrorBanner
            banner={{
              kind: "error",
              text: "too many requests",
              error: new StudioApiError({
                status: 429,
                code: "RATE_LIMITED",
                message: "too many requests",
              }),
            }}
            onDismiss={vi.fn()}
            onOpenSettings={onOpenSettingsFn}
            onRetry={onRetryFn}
          />
        </div>
      </I18nProvider>,
    );

    const alerts = screen.getAllByRole("alert");
    expect(alerts[0]).toHaveTextContent("[FORBIDDEN]");
    expect(
      within(alerts[0]!).queryByRole("button", {
        name: UI_STRINGS["err.cta.trust_pack"].en,
      }),
    ).not.toBeInTheDocument();
    expect(alerts[1]).toHaveTextContent("[SERIES_ALREADY_STARTED]");
    expect(
      within(alerts[1]!).queryByRole("button", {
        name: UI_STRINGS["err.cta.reload_drafts"].en,
      }),
    ).not.toBeInTheDocument();
    expect(alerts[2]).toHaveTextContent("[RATE_LIMITED]");
    expect(
      within(alerts[2]!).queryByRole("button", {
        name: UI_STRINGS["err.cta.open_settings"].en,
      }),
    ).not.toBeInTheDocument();
    expect(
      within(alerts[2]!).getByRole("button", {
        name: UI_STRINGS["common.retry"].en,
      }),
    ).toBeInTheDocument();
  });

  it("suppresses Reload Drafts on VERSION_CONFLICT, marks REPLAY_BUILD_FAILED retryable, and keeps REPLAY_TOO_LARGE non-retryable", () => {
    render(
      <I18nProvider initialLocale="en">
        <div>
          <ErrorBanner
            banner={{
              kind: "error",
              text: "cas conflict",
              error: new StudioApiError({
                status: 409,
                code: "VERSION_CONFLICT",
                message: "cas conflict",
              }),
            }}
            onDismiss={vi.fn()}
            onReloadDrafts={vi.fn()}
            onOpenSettings={vi.fn()}
          />
          <ErrorBanner
            banner={{
              kind: "error",
              text: "build failed",
              error: new StudioApiError({
                status: 502,
                code: "REPLAY_BUILD_FAILED",
                message: "build failed",
              }),
            }}
            onDismiss={vi.fn()}
            onRetry={vi.fn()}
            onOpenSettings={vi.fn()}
          />
          <ErrorBanner
            banner={{
              kind: "error",
              text: "too large",
              error: new StudioApiError({
                status: 413,
                code: "REPLAY_TOO_LARGE",
                message: "too large",
              }),
            }}
            onDismiss={vi.fn()}
            onRetry={vi.fn()}
            onOpenSettings={vi.fn()}
            onReloadDrafts={vi.fn()}
          />
        </div>
      </I18nProvider>,
    );

    const alerts = screen.getAllByRole("alert");
    expect(alerts[0]).toHaveTextContent(
      `[VERSION_CONFLICT] ${ERROR_MESSAGES.VERSION_CONFLICT.en}`,
    );
    expect(
      within(alerts[0]!).queryByRole("button", {
        name: UI_STRINGS["err.cta.reload_drafts"].en,
      }),
    ).not.toBeInTheDocument();

    expect(alerts[1]).toHaveTextContent(
      `[REPLAY_BUILD_FAILED] ${ERROR_MESSAGES.REPLAY_BUILD_FAILED.en}`,
    );
    expect(
      within(alerts[1]!).getByRole("button", {
        name: UI_STRINGS["common.retry"].en,
      }),
    ).toBeInTheDocument();
    expect(
      within(alerts[1]!).queryByRole("button", {
        name: UI_STRINGS["err.cta.open_settings"].en,
      }),
    ).not.toBeInTheDocument();

    expect(alerts[2]).toHaveTextContent(
      `[REPLAY_TOO_LARGE] ${ERROR_MESSAGES.REPLAY_TOO_LARGE.en}`,
    );
    expect(
      within(alerts[2]!).queryByRole("button", {
        name: UI_STRINGS["common.retry"].en,
      }),
    ).not.toBeInTheDocument();
    expect(
      within(alerts[2]!).queryByRole("button", {
        name: UI_STRINGS["err.cta.open_settings"].en,
      }),
    ).not.toBeInTheDocument();
    expect(
      within(alerts[2]!).queryByRole("button", {
        name: UI_STRINGS["err.cta.reload_drafts"].en,
      }),
    ).not.toBeInTheDocument();
  });
});
