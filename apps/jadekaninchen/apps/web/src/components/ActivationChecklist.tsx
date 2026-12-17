import { useState } from "react";
import {
  activationComplete,
  checklistStorageKey,
  deriveActivationChecklist,
  type ActivationItem,
} from "../lib/onboarding-model.js";
import { formatNumber, type LocaleCode } from "../locale/index.js";
import type { AccountItem, ConversationItem } from "../types.js";
import {
  Btn,
  cx,
  localizeHumanError,
  Spinner,
  StateBadge,
  type Translator,
} from "./ui.js";

function readDismissed(accountId: string): boolean {
  try {
    return window.localStorage.getItem(checklistStorageKey(accountId)) === "1";
  } catch {
    return false;
  }
}

export function ActivationChecklist({
  t,
  locale,
  account,
  conversations,
  startError,
  retrying,
  onRetry,
  onOpenLogs,
  onEditConfig,
}: {
  t: Translator;
  locale: LocaleCode;
  account: AccountItem;
  conversations: ConversationItem[];
  startError?: { title?: string; raw?: string } | null;
  retrying: boolean;
  onRetry: () => void;
  onOpenLogs: () => void;
  onEditConfig: () => void;
}) {
  const items = deriveActivationChecklist(account, conversations, startError);
  const complete = activationComplete(items);
  const [dismissed, setDismissed] = useState(() => readDismissed(account.id));
  const [expanded, setExpanded] = useState<string | null>(
    () => items.find((item) => item.state === "failed")?.id ?? null,
  );

  if (dismissed) return null;

  const doneCount = items.filter((item) => item.state === "done").length;

  const dismiss = () => {
    setDismissed(true);
    try {
      window.localStorage.setItem(checklistStorageKey(account.id), "1");
    } catch {
      // A blocked localStorage only costs the persisted flag, not the checklist.
    }
  };

  const titleFor = (item: ActivationItem): string => {
    if (item.id === "key") return t("checklistKeyTitle");
    if (item.id === "connection") return t("checklistConnectionTitle");
    return t("checklistMessageTitle");
  };

  const stateLabel = (item: ActivationItem): string => {
    if (item.state === "done") return t("checklistStateDone");
    if (item.id === "connection" && item.state === "failed") {
      return t("checklistStateFailed");
    }
    return t("checklistStatePending");
  };

  const renderDetail = (item: ActivationItem) => {
    if (item.id === "key") {
      return (
        <>
          <span>{t("checklistKeyDetail")}</span>
          {item.state === "failed" ? (
            <span className="jk-field-error" role="alert">
              {t("checklistKeyMissing")}
            </span>
          ) : null}
        </>
      );
    }
    if (item.id === "connection") {
      const localizedHuman = localizeHumanError(account.runtime.humanError, t);
      const displayErrorTitle = localizedHuman?.title ?? item.errorTitle;
      return (
        <>
          <span className="jk-check-meta">
            {item.syncState ? <StateBadge state={item.syncState} /> : null}
            <span>
              {displayErrorTitle
                ? t("checklistConnectionFailedDetail", {
                    label: t("checklistConnectionFailed"),
                    detail: displayErrorTitle,
                  })
                : item.state === "done"
                  ? t("checklistConnectionDetail")
                  : t("checklistConnectionPending")}
            </span>
          </span>
          {displayErrorTitle ? (
            <div className="jk-error-box" role="alert">
              <strong>{displayErrorTitle}</strong>
              {localizedHuman?.suggestion ? (
                <span>{localizedHuman.suggestion}</span>
              ) : null}
              {item.errorRaw ? (
                <span className="raw">{item.errorRaw}</span>
              ) : null}
            </div>
          ) : null}
          <div className="jk-actions">
            <Btn small kind="primary" disabled={retrying} onClick={onRetry}>
              {retrying ? <Spinner size={11} label={t("busy")} /> : null}
              {t("errorRetry")}
            </Btn>
            <Btn small onClick={onOpenLogs}>
              {t("errorLogs")}
            </Btn>
            <Btn small onClick={onEditConfig}>
              {t("checklistEdit")}
            </Btn>
          </div>
        </>
      );
    }
    return (
      <span>
        {item.state === "done"
          ? t("checklistMessageDetail", {
              conversations: formatNumber(item.conversationCount ?? 0, locale),
              messages: formatNumber(item.messageCount ?? 0, locale),
            })
          : t("checklistMessagePending")}
      </span>
    );
  };

  return (
    <section className="jk-checklist" aria-label={t("checklistTitle")}>
      <div className="jk-checklist-head">
        <h2>{t("checklistTitle")}</h2>
        <span className="jk-note jk-num">
          {t("checklistProgress", { done: doneCount, total: items.length })}
        </span>
        {complete ? (
          <Btn small onClick={dismiss}>
            {t("checklistDismiss")}
          </Btn>
        ) : null}
      </div>
      <ul className="jk-checklist-list">
        {items.map((item) => {
          const isOpen = expanded === item.id;
          return (
            <li key={item.id} data-state={item.state}>
              <button
                type="button"
                className={cx("jk-check-row")}
                aria-expanded={isOpen}
                onClick={() => setExpanded(isOpen ? null : item.id)}
              >
                <span className="jk-check-icon" aria-hidden="true">
                  {item.state === "done"
                    ? "✓"
                    : item.state === "failed"
                      ? "!"
                      : "○"}
                </span>
                <span className="jk-check-label">{titleFor(item)}</span>
                <span className="jk-check-state">{stateLabel(item)}</span>
                <span className="jk-check-caret" aria-hidden="true">
                  {isOpen ? "▾" : "▸"}
                </span>
              </button>
              {isOpen ? (
                <div className="jk-check-detail">{renderDetail(item)}</div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
