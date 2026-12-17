import type { ReactNode } from "react";
import { formatClockTime, type ViewKey } from "../lib/navigation.js";
import type { AccountItem, SyncState } from "../types.js";
import {
  SUPPORTED_LOCALES,
  type DictKey,
  type LocaleCode,
} from "../locale/index.js";
import { ErrorBanner } from "./ErrorBanner.js";
import {
  Btn,
  cx,
  RabbitIcon,
  Skeleton,
  Spinner,
  StateBadge,
  stateClass,
  ToastHost,
  type ToastItem,
  type Translator,
} from "./ui.js";

const NAV_ITEMS: Array<{ view: ViewKey; labelKey: DictKey }> = [
  { view: "overview", labelKey: "navOverview" },
  { view: "conversations", labelKey: "navConversations" },
  { view: "presets", labelKey: "navPresets" },
  { view: "settings", labelKey: "navSettings" },
];

function NavIcon({ view }: { view: ViewKey | "logs" }) {
  const common = {
    width: 16,
    height: 16,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.7,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
    "aria-hidden": true,
  };
  switch (view) {
    case "overview":
      return (
        <svg {...common}>
          <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
          <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
          <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
          <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
        </svg>
      );
    case "conversations":
      return (
        <svg {...common}>
          <path d="M4 5.5h16v10.5h-9.5L5 19.5v-3.5H4z" />
        </svg>
      );
    case "presets":
      return (
        <svg {...common}>
          <path d="M12 3.5l8.5 4.5L12 12.5 3.5 8z" />
          <path d="M3.5 12.5L12 17l8.5-4.5" />
          <path d="M3.5 16.5L12 21l8.5-4.5" />
        </svg>
      );
    case "settings":
      return (
        <svg {...common}>
          <path d="M4 7h16M4 12h16M4 17h16" />
          <circle cx="9" cy="7" r="2" />
          <circle cx="15" cy="12" r="2" />
          <circle cx="7" cy="17" r="2" />
        </svg>
      );
    default:
      return (
        <svg {...common}>
          <path d="M5 6.5h14M5 10.5h14M5 14.5h10M5 18.5h7" />
        </svg>
      );
  }
}

function SearchIcon() {
  return (
    <svg
      width={13}
      height={13}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      aria-hidden="true"
      className="jk-topbar-command-icon"
    >
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="M15.5 15.5L20 20" />
    </svg>
  );
}

export function AppShell({
  t,
  locale,
  onSelectLocale,
  accounts,
  selectedAccountId,
  currentState,
  onSelectAccount,
  onAddAccount,
  checkedAccountIds,
  onToggleAccountChecked,
  batchBar,
  view,
  onViewChange,
  railCollapsed,
  onToggleRail,
  lastUpdatedAt,
  refreshing,
  onRefresh,
  showLock,
  onLock,
  loading,
  banner,
  shortcutLabel,
  onOpenCommandPalette,
  onOpenConnectionDrawer,
  onOpenLogs,
  logsShortcutLabel,
  toasts,
  onDismissToast,
  children,
}: {
  t: Translator;
  locale: LocaleCode;
  onSelectLocale: (next: LocaleCode) => void;
  accounts: AccountItem[];
  selectedAccountId: string;
  currentState: SyncState | null;
  onSelectAccount: (id: string) => void;
  onAddAccount: () => void;
  checkedAccountIds: ReadonlySet<string>;
  onToggleAccountChecked: (id: string) => void;
  batchBar?: ReactNode;
  view: ViewKey;
  onViewChange: (view: ViewKey) => void;
  railCollapsed: boolean;
  onToggleRail: () => void;
  lastUpdatedAt: number | null;
  refreshing: boolean;
  onRefresh: () => void;
  showLock: boolean;
  onLock: () => void;
  loading: boolean;
  banner: {
    title: string;
    detail?: string;
    retrying: boolean;
    onDetails?: () => void;
    onLogs: () => void;
    onRetry: () => void;
  } | null;
  shortcutLabel: string;
  onOpenCommandPalette: () => void;
  onOpenConnectionDrawer: () => void;
  onOpenLogs: () => void;
  logsShortcutLabel: string;
  toasts: ToastItem[];
  onDismissToast: (id: number) => void;
  children: ReactNode;
}) {
  return (
    <div className="jk-root">
      <header className="jk-topbar">
        <div className="jk-logo" aria-hidden="true">
          <RabbitIcon size={18} />
        </div>
        <div className="jk-topbar-brand">
          <span className="jk-topbar-title">{t("title")}</span>
        </div>

        <select
          className="jk-select jk-topbar-account"
          aria-label={t("accountPicker")}
          value={selectedAccountId}
          disabled={accounts.length === 0}
          onChange={(event) => onSelectAccount(event.target.value)}
        >
          {accounts.length === 0 ? (
            <option value="">{t("selectAccount")}</option>
          ) : (
            accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.label}
              </option>
            ))
          )}
        </select>

        {currentState ? (
          <button
            type="button"
            className="jk-topbar-badge"
            title={t("connectionDetails")}
            aria-label={t("connectionDetails")}
            onClick={onOpenConnectionDrawer}
          >
            <StateBadge state={currentState} />
          </button>
        ) : null}

        <span className="jk-topbar-updated jk-num">
          {lastUpdatedAt
            ? t("updatedAt", { time: formatClockTime(lastUpdatedAt) })
            : t("updatedNever")}
        </span>

        <div className="jk-topbar-spacer" />

        <Btn
          small
          title={`${t("commandOpen")} (${shortcutLabel})`}
          ariaLabel={t("commandOpen")}
          onClick={onOpenCommandPalette}
        >
          <SearchIcon />
          <span className="jk-topbar-command-label">{t("commandOpen")}</span>
          <kbd className="jk-kbd">{shortcutLabel}</kbd>
        </Btn>
        <Btn small disabled={refreshing} onClick={onRefresh}>
          {refreshing ? (
            <>
              <Spinner size={12} label={t("busy")} />
              {t("refresh")}
            </>
          ) : (
            t("refresh")
          )}
        </Btn>
        <select
          className="jk-select jk-topbar-locale"
          aria-label={t("languagePicker")}
          value={locale}
          onChange={(event) => onSelectLocale(event.target.value as LocaleCode)}
        >
          {SUPPORTED_LOCALES.map((item) => (
            <option key={item.code} value={item.code}>
              {item.label}
            </option>
          ))}
        </select>
        {showLock ? (
          <Btn small onClick={onLock}>
            {t("authLogout")}
          </Btn>
        ) : null}
      </header>

      {banner ? (
        <ErrorBanner
          t={t}
          title={banner.title}
          detail={banner.detail}
          retrying={banner.retrying}
          onDetails={banner.onDetails}
          onLogs={banner.onLogs}
          onRetry={banner.onRetry}
        />
      ) : null}

      <div className="jk-shell-body">
        <aside
          className={cx("jk-rail", railCollapsed && "is-collapsed")}
          aria-label={t("railAccounts")}
        >
          <div className="jk-rail-inner">
            <div className="jk-rail-group">
              <div className="jk-rail-section-label">{t("railAccounts")}</div>
              <div className="jk-rail-accounts">
                {loading ? (
                  <div
                    className="jk-rail-skeleton"
                    role="status"
                    aria-label={t("loadingWorkspace")}
                  >
                    <Skeleton height={32} />
                    <Skeleton height={32} />
                    <Skeleton height={32} />
                  </div>
                ) : accounts.length === 0 ? (
                  <span className="jk-rail-empty">{t("noAccounts")}</span>
                ) : (
                  accounts.map((account) => {
                    const isCurrent = account.id === selectedAccountId;
                    const isChecked = checkedAccountIds.has(account.id);
                    return (
                      <div
                        key={account.id}
                        className={cx(
                          "jk-rail-account-row",
                          isChecked && "is-checked",
                        )}
                      >
                        <input
                          type="checkbox"
                          className="jk-rail-select"
                          checked={isChecked}
                          aria-label={t("batchSelectAccount", {
                            label: account.label,
                          })}
                          onChange={() => onToggleAccountChecked(account.id)}
                        />
                        <button
                          type="button"
                          className="jk-rail-account"
                          aria-current={isCurrent ? "true" : undefined}
                          title={account.label}
                          onClick={() => onSelectAccount(account.id)}
                        >
                          <span
                            className={cx(
                              "jk-dot",
                              stateClass(account.runtime.syncState),
                            )}
                          />
                          <span className="jk-rail-label">{account.label}</span>
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
              <button
                type="button"
                className="jk-rail-add"
                title={t("railAddAccount")}
                onClick={onAddAccount}
              >
                <span className="jk-rail-icon" aria-hidden="true">
                  +
                </span>
                <span className="jk-rail-label jk-rail-add-label">
                  {t("railAddAccount")}
                </span>
              </button>
            </div>

            <div className="jk-rail-divider" />

            <nav className="jk-rail-nav" aria-label={t("railViews")}>
              {NAV_ITEMS.map((item) => {
                const isCurrent = view === item.view;
                return (
                  <button
                    key={item.view}
                    type="button"
                    aria-current={isCurrent ? "page" : undefined}
                    title={t(item.labelKey)}
                    onClick={() => onViewChange(item.view)}
                  >
                    <span className="jk-rail-icon">
                      <NavIcon view={item.view} />
                    </span>
                    <span className="jk-rail-label">{t(item.labelKey)}</span>
                  </button>
                );
              })}
            </nav>

            <div className="jk-rail-divider" />

            <button
              type="button"
              className="jk-rail-logs"
              title={`${t("navLogs")} (${logsShortcutLabel})`}
              aria-label={`${t("navLogs")} (${logsShortcutLabel})`}
              onClick={onOpenLogs}
            >
              <span className="jk-rail-icon">
                <NavIcon view="logs" />
              </span>
              <span className="jk-rail-label">{t("navLogs")}</span>
              <kbd className="jk-kbd jk-rail-kbd">{logsShortcutLabel}</kbd>
            </button>

            <div className="jk-rail-footer">
              <button
                type="button"
                className="jk-rail-toggle"
                aria-expanded={!railCollapsed}
                title={railCollapsed ? t("railExpand") : t("railCollapse")}
                onClick={onToggleRail}
              >
                <span className="jk-rail-icon" aria-hidden="true">
                  {railCollapsed ? "»" : "«"}
                </span>
                <span className="jk-rail-label">
                  {railCollapsed ? t("railExpand") : t("railCollapse")}
                </span>
              </button>
            </div>
          </div>
        </aside>

        <main className="jk-main">
          <div className="jk-main-inner">
            {loading ? (
              <div
                className="jk-main-skeleton"
                role="status"
                aria-label={t("loadingWorkspace")}
              >
                <Skeleton height={20} width="38%" />
                <Skeleton height={48} />
                <Skeleton height={48} />
                <Skeleton height={48} />
              </div>
            ) : (
              children
            )}
          </div>
        </main>
        {batchBar ? (
          <div
            className={cx(
              "jk-batch-dock",
              railCollapsed && "is-rail-collapsed",
            )}
          >
            {batchBar}
          </div>
        ) : null}
      </div>

      <ToastHost
        toasts={toasts}
        onDismiss={onDismissToast}
        regionLabel={t("notifications")}
        dismissLabel={t("dismiss")}
      />
    </div>
  );
}
