import { getApiErrorInfo } from "../api.js";

export type BannerState = {
  kind: "ok" | "error" | "warn";
  text: string;
  error?: unknown;
};

type Props = {
  banner: BannerState;
  onDismiss: () => void;
  onRetry?: (() => void) | undefined;
  onReloadDrafts?: (() => void) | undefined;
  onTrustPack?: (() => void) | undefined;
  onOpenSettings?: (() => void) | undefined;
};

/**
 * Renders status/error banners with structured StudioApiError detail lists and
 * targeted recovery actions (409 conflict reload, 403 trust, 400 LLM settings,
 * and 502/504/network retry).
 */
export function ErrorBanner({
  banner,
  onDismiss,
  onRetry,
  onReloadDrafts,
  onTrustPack,
  onOpenSettings,
}: Props) {
  const info =
    banner.kind === "error" && banner.error !== undefined
      ? getApiErrorInfo(banner.error)
      : null;

  const isConflict =
    info !== null &&
    (info.status === 409 ||
      info.code === "REVISION_CONFLICT" ||
      info.code === "STALE_DIGEST");
  const isUntrusted =
    info !== null && (info.status === 403 || info.code === "PACK_NOT_TRUSTED");
  const isLlmConfig = info !== null && info.code === "LLM_NOT_CONFIGURED";
  const isUpstreamOrRetryable =
    info !== null &&
    (info.retryable ||
      info.code.startsWith("NAKAMA_") ||
      info.code.startsWith("LLM_"));

  return (
    <div
      className={`banner ${banner.kind} stack`}
      style={{ gap: 6 }}
      role={banner.kind === "error" ? "alert" : "status"}
      aria-live={banner.kind === "error" ? "assertive" : "polite"}
    >
      <div className="row-between">
        <span>
          {info?.code &&
          info.code !== "CLIENT_ERROR" &&
          info.code !== "HTTP_ERROR"
            ? `[${info.code}] ${banner.text}`
            : banner.text}
        </span>
        <div className="row">
          {isConflict && onReloadDrafts && (
            <button type="button" className="sm" onClick={onReloadDrafts}>
              Reload Latest Drafts
            </button>
          )}
          {isUntrusted && onTrustPack && (
            <button type="button" className="sm" onClick={onTrustPack}>
              Trust Pack Scripts
            </button>
          )}
          {(isLlmConfig || isUpstreamOrRetryable) && onOpenSettings && (
            <button type="button" className="sm" onClick={onOpenSettings}>
              Open Settings
            </button>
          )}
          {(onRetry || isUpstreamOrRetryable) && onRetry && (
            <button type="button" className="sm" onClick={onRetry}>
              Retry
            </button>
          )}
          <button type="button" className="sm" onClick={onDismiss}>
            Dismiss
          </button>
        </div>
      </div>
      {info?.details && info.details.length > 0 && (
        <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12 }}>
          {info.details.slice(0, 8).map((d, idx) => (
            <li key={idx}>
              {d.field ? <span className="mono">{d.field}: </span> : null}
              {d.message}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
