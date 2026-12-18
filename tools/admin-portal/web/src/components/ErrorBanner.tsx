import { getApiErrorInfo } from "../api.js";
import { useI18n } from "../i18n.js";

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
 * Renders status/error banners with structured StudioApiError detail lists,
 * localized error summaries, and targeted recovery actions.
 */
export function ErrorBanner({
  banner,
  onDismiss,
  onRetry,
  onReloadDrafts,
  onTrustPack,
  onOpenSettings,
}: Props) {
  const { t, tError } = useI18n();
  const info =
    banner.kind === "error" && banner.error !== undefined
      ? getApiErrorInfo(banner.error)
      : null;

  const isConflict =
    info !== null &&
    (info.code === "REVISION_CONFLICT" ||
      info.code === "STALE_DIGEST" ||
      (info.status === 409 &&
        info.code !== "SERIES_ALREADY_STARTED" &&
        info.code !== "VERSION_CONFLICT"));
  const isUntrusted =
    info !== null &&
    (info.code === "PACK_NOT_TRUSTED" ||
      (info.status === 403 &&
        info.code !== "READ_ONLY_PACK" &&
        info.code !== "CSRF_ORIGIN_REJECTED" &&
        info.code !== "FORBIDDEN"));
  const isLlmConfig = info !== null && info.code === "LLM_NOT_CONFIGURED";
  const isRateLimited =
    info !== null &&
    (info.code === "LLM_RATE_LIMITED" ||
      info.code === "RATE_LIMITED" ||
      info.status === 429);
  const isCircuitOpen = info !== null && info.code === "LLM_CIRCUIT_OPEN";
  const isTransientLlmCooldown = isRateLimited || isCircuitOpen;
  const isServiceSettingsError =
    info !== null &&
    !isTransientLlmCooldown &&
    (info.code.startsWith("NAKAMA_") || info.code.startsWith("LLM_"));
  const isUpstreamOrRetryable =
    info !== null && (info.retryable || isServiceSettingsError);
  const retryAfterDetail = isTransientLlmCooldown
    ? info?.details?.find(
        (d) => d.code === "RETRY_AFTER" || d.field === "retryAfterSec",
      )
    : undefined;
  const retryAfterSeconds = retryAfterDetail
    ? Number.parseInt(retryAfterDetail.message, 10)
    : Number.NaN;

  const displayText =
    info?.code && info.code !== "CLIENT_ERROR" && info.code !== "HTTP_ERROR"
      ? `[${info.code}] ${tError(info.code, banner.text)}`
      : banner.text;

  return (
    <div
      className={`banner ${banner.kind} stack`}
      style={{ gap: 6 }}
      role={banner.kind === "error" ? "alert" : "status"}
    >
      <div className="row-between">
        <div>
          <span>{displayText}</span>
          {isTransientLlmCooldown && (
            <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
              {Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
                ? t(
                    isCircuitOpen
                      ? "err.circuit_open_hint"
                      : "err.rate_limit_hint",
                    { seconds: retryAfterSeconds },
                  )
                : t(
                    isCircuitOpen
                      ? "err.circuit_open_generic"
                      : "err.rate_limit_generic",
                  )}
            </div>
          )}
        </div>
        <div className="row">
          {isConflict && onReloadDrafts && (
            <button type="button" className="sm" onClick={onReloadDrafts}>
              {t("err.cta.reload_drafts")}
            </button>
          )}
          {isUntrusted && onTrustPack && (
            <button type="button" className="sm" onClick={onTrustPack}>
              {t("err.cta.trust_pack")}
            </button>
          )}
          {(isLlmConfig || isServiceSettingsError) && onOpenSettings && (
            <button type="button" className="sm" onClick={onOpenSettings}>
              {t("err.cta.open_settings")}
            </button>
          )}
          {(onRetry || isUpstreamOrRetryable) &&
            onRetry &&
            info?.code !== "REPLAY_TOO_LARGE" && (
              <button type="button" className="sm" onClick={onRetry}>
                {t("common.retry")}
              </button>
            )}
          <button type="button" className="sm" onClick={onDismiss}>
            {t("common.dismiss")}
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
