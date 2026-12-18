import { memo, type KeyboardEvent } from "react";
import { resolveLocalizedText, type LocaleCode } from "@tcg/platform-kernel";
import type {
  DraftCardView,
  ReviewStatus,
} from "../../../../server/studio-types.js";
import { useI18n } from "../../i18n.js";

function statusPillTone(status: ReviewStatus): string {
  if (status === "verified") return "ok";
  if (status === "blocked") return "error";
  if (status === "needs_review" || status === "draft") return "warn";
  return "";
}

type Props = {
  view: DraftCardView;
  rowIdx: number;
  isActive: boolean;
  isSelected: boolean;
  isTabbable: boolean;
  previewLocale: LocaleCode;
  rowRef?: (el: HTMLTableRowElement | null) => void;
  onFocusRow: (cardId: string) => void;
  onSelect: (cardId: string) => void;
  onToggleSelect: (cardId: string) => void;
  onRowKeyDown: (
    e: KeyboardEvent<HTMLTableRowElement>,
    rowIdx: number,
    cardId: string,
  ) => void;
};

/**
 * Memoized card catalog row taking scalar selection/active/roving booleans so
 * editor typing and unrelated checkbox toggles do not re-render every row.
 */
export const CardCatalogRow = memo(function CardCatalogRow({
  view,
  rowIdx,
  isActive,
  isSelected,
  isTabbable,
  previewLocale,
  rowRef,
  onFocusRow,
  onSelect,
  onToggleSelect,
  onRowKeyDown,
}: Props) {
  const { t } = useI18n();
  const { card, draft, staleDigest } = view;
  const status: ReviewStatus = draft?.status ?? "unparsed";
  const locks = draft?.manualOverrides.lockedFields.length ?? 0;
  const propCount = draft?.pendingProposals?.length ?? 0;
  const localizedName =
    resolveLocalizedText(card.name, previewLocale) || card.name.en;
  const showEnSubtitle =
    previewLocale !== "en" && localizedName !== card.name.en;
  const nameLang =
    previewLocale !== "en" && localizedName === card.name.en
      ? "en"
      : previewLocale;
  const statusKey = `studio.status.${status}` as Parameters<typeof t>[0];

  return (
    <tr
      ref={rowRef}
      tabIndex={isTabbable ? 0 : -1}
      aria-selected={isActive}
      className={`selectable ${isActive ? "selected" : ""}`}
      onFocus={() => onFocusRow(card.cardId)}
      onClick={() => {
        onFocusRow(card.cardId);
        onSelect(card.cardId);
      }}
      onKeyDown={(e) => onRowKeyDown(e, rowIdx, card.cardId)}
    >
      <td onClick={(e) => e.stopPropagation()}>
        <input
          type="checkbox"
          tabIndex={isTabbable ? 0 : -1}
          aria-label={t("studio.row.select_aria", { cardId: card.cardId })}
          checked={isSelected}
          onChange={() => onToggleSelect(card.cardId)}
        />
      </td>
      <td>
        <div style={{ fontWeight: 600 }}>
          <span className="mono">{card.cardId}</span>{" "}
          <span lang={nameLang}>{localizedName}</span>
        </div>
        {showEnSubtitle && (
          <div className="muted" lang="en" style={{ fontSize: 11 }}>
            {card.name.en}
          </div>
        )}
        <div className="muted" style={{ fontSize: 11.5 }}>
          {card.setId}
          {card.cost !== undefined
            ? ` · ${t("studio.row.cost", { cost: card.cost })}`
            : ""}
          {card.level !== undefined
            ? ` · ${t("studio.row.level", { level: card.level })}`
            : ""}
        </div>
      </td>
      <td>
        <div>{card.cardType}</div>
        <div className="muted" style={{ fontSize: 11.5 }}>
          {card.colors.join(", ")}
        </div>
      </td>
      <td>
        <div className="row" style={{ gap: 4 }}>
          <span className={`pill ${statusPillTone(status)}`}>
            {t(statusKey)}
          </span>
          {locks > 0 && (
            <span className="pill info" title={t("studio.row.locked_title")}>
              {t("studio.row.lock_badge", { count: locks })}
            </span>
          )}
          {staleDigest && (
            <span className="pill warn">{t("studio.row.stale_badge")}</span>
          )}
          {propCount > 0 && (
            <span className="pill violet">
              {t("studio.row.proposals_badge", { count: propCount })}
            </span>
          )}
        </div>
      </td>
    </tr>
  );
});
