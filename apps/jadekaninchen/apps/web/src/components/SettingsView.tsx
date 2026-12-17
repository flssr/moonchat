import { useCallback, useEffect, useRef, useState } from "react";
import {
  apiRequest,
  checkDesktopUpdates,
  isElectronBridge,
  openExternalUrl,
  pickDesktopDirectory,
  setDesktopAutoLaunch,
} from "../api.js";
import {
  buildConfigPayload,
  CUSTOM_TIMEZONE,
  draftFromConfig,
  formatDurationHuman,
  isSettingsDirty,
  isSettingsTabDirty,
  SETTINGS_TABS,
  settingsErrors,
  TIMEZONE_PRESETS,
  timezoneSelectValue,
  usagePercent,
  type SettingsDraft,
  type SettingsField,
  type SettingsTab,
} from "../lib/settings-model.js";
import { matchesShortcut, type PlatformKind } from "../lib/shortcuts.js";
import {
  formatCurrencyUsd,
  formatNumber,
  normalizeLocale,
  SUPPORTED_LOCALES,
  type DictKey,
  type LocaleCode,
} from "../locale/index.js";
import type {
  CostSummary,
  DesktopAppMeta,
  GlobalConfig,
  UpdateCheckResult,
} from "../types.js";
import {
  Btn,
  cx,
  Field,
  InlineConfirm,
  Skeleton,
  Spinner,
  Switch,
  type Translator,
} from "./ui.js";

const TAB_LABEL: Record<SettingsTab, DictKey> = {
  general: "settingsTabGeneral",
  desktop: "settingsTabDesktop",
  runtime: "settingsTabRuntime",
  cost: "settingsTabCost",
};

/**
 * Four-tab settings page with a 56px sticky save bar. The draft is local state;
 * background polling may refresh `config` but never overwrites an edited draft
 * (see the guarded sync effect below).
 */
export function SettingsView({
  t,
  locale,
  onSelectLocale,
  platform,
  config,
  cost,
  accountLabel,
  appMeta,
  runtimeInfo,
  pendingLeave,
  onDirtyChange,
  onDiscardLeave,
  onStay,
  onAppMetaChange,
  onSaved,
  onSaveError,
}: {
  t: Translator;
  locale: LocaleCode;
  onSelectLocale: (next: LocaleCode) => void;
  platform: PlatformKind;
  config: GlobalConfig | null;
  cost: CostSummary | null;
  accountLabel: string | null;
  appMeta: DesktopAppMeta | null;
  runtimeInfo: {
    pid: number;
    homeDir: string;
    uptimeSec: number;
    version?: string;
  } | null;
  /** App is waiting for a "discard and leave settings" answer. */
  pendingLeave: boolean;
  onDirtyChange: (dirty: boolean) => void;
  onDiscardLeave: () => void;
  onStay: () => void;
  onAppMetaChange: (next: DesktopAppMeta) => void;
  onSaved: () => Promise<void>;
  onSaveError: (message: string) => void;
}) {
  const [tab, setTab] = useState<SettingsTab>("general");
  const [pendingTab, setPendingTab] = useState<SettingsTab | null>(null);
  const [draft, setDraft] = useState<SettingsDraft>(() =>
    draftFromConfig(config, locale),
  );
  const [saving, setSaving] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [autoLaunchBusy, setAutoLaunchBusy] = useState(false);
  const [autoLaunchNotice, setAutoLaunchNotice] = useState("");
  const [desktopError, setDesktopError] = useState("");
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(
    null,
  );

  const panelRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const dirty = isSettingsDirty(draft, config, locale);
  const errors = settingsErrors(draft);
  const errorFor = (field: SettingsField) =>
    showErrors ? errors.find((entry) => entry.field === field) : undefined;

  useEffect(() => {
    onDirtyChange(dirty);
  }, [dirty, onDirtyChange]);

  // Only a fresh server value may reset the draft, and only while the user has
  // no unsaved edits: a 4s poll must never discard local typing.
  const configKey = config
    ? [
        config.timezone,
        config.language,
        config.defaultApiBase,
        config.workspaceRoot ?? "",
        config.debounceMs,
        config.chunkPauseMs,
        config.backlogThresholdMs,
        locale,
      ].join("\u0000")
    : "";
  useEffect(() => {
    if (!config) return;
    if (isSettingsDirty(draftRef.current, config, locale)) return;
    setDraft(draftFromConfig(config, locale));
    // Compare only when a value changes; a new object identity from polling is not news.
  }, [configKey]);

  useEffect(() => {
    return () => onDirtyChange(false);
  }, [onDirtyChange]);

  const focusField = (field: SettingsField) => {
    const nodes = panelRef.current?.querySelectorAll<HTMLElement>(
      `[data-field="${field}"]`,
    );
    nodes?.[nodes.length - 1]?.focus();
  };

  const tabForField = (field: SettingsField): SettingsTab =>
    field === "debounceMs" ||
    field === "chunkPauseMs" ||
    field === "backlogThresholdMs"
      ? "runtime"
      : "general";

  const focusFirstControl = () => {
    panelRef.current
      ?.querySelector<HTMLElement>("input, select, textarea, button")
      ?.focus();
  };

  const discardDraft = () => {
    setDraft(draftFromConfig(config, locale));
    setShowErrors(false);
    setError("");
    setNotice("");
    setPendingTab(null);
  };

  const updateField = (patch: Partial<SettingsDraft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    setNotice("");
  };

  const handleSave = useCallback(async () => {
    if (!config || saving || !isSettingsDirty(draftRef.current, config, locale))
      return;
    const currentErrors = settingsErrors(draftRef.current);
    if (currentErrors.length > 0) {
      const first = currentErrors[0];
      setShowErrors(true);
      setError(t(first.messageKey));
      setTab(tabForField(first.field));
      window.requestAnimationFrame(() => focusField(first.field));
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const payload = buildConfigPayload(draftRef.current);
      await apiRequest("/api/config", { method: "PUT", body: payload });
      const nextLocale = normalizeLocale(payload.language);
      if (nextLocale && nextLocale !== locale) {
        onSelectLocale(nextLocale);
      }
      setDraft(payload);
      setShowErrors(false);
      setPendingTab(null);
      setNotice(t("settingsSaved"));
      await onSaved();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setError(message);
      onSaveError(message);
    } finally {
      setSaving(false);
    }
  }, [config, locale, onSaveError, onSaved, onSelectLocale, saving, t]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (!matchesShortcut(event, { key: "s", primary: true }, platform))
        return;
      // Always swallow the browser save dialog, even on read-only tabs.
      event.preventDefault();
      if (tab !== "general" && tab !== "runtime") return;
      void handleSave();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [handleSave, platform, tab]);

  const selectTab = (next: SettingsTab) => {
    if (next === tab) return;
    if (dirty) {
      setPendingTab(next);
      return;
    }
    setTab(next);
    setError("");
    setNotice("");
  };

  const onTabKeyDown = (event: React.KeyboardEvent, index: number) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    const delta = event.key === "ArrowRight" ? 1 : -1;
    const nextIndex =
      (index + delta + SETTINGS_TABS.length) % SETTINGS_TABS.length;
    selectTab(SETTINGS_TABS[nextIndex]);
    tabRefs.current[nextIndex]?.focus();
  };

  const confirmSwitch = () => {
    if (pendingLeave) {
      onDiscardLeave();
      return;
    }
    const next = pendingTab;
    discardDraft();
    if (next) setTab(next);
    window.requestAnimationFrame(focusFirstControl);
  };

  const cancelSwitch = () => {
    setPendingTab(null);
    if (pendingLeave) onStay();
  };

  const handlePickWorkspace = async () => {
    const picked = await pickDesktopDirectory(draft.workspaceRoot || undefined);
    if (!picked.canceled && picked.path) {
      updateField({ workspaceRoot: picked.path });
    }
  };

  const handleToggleAutoLaunch = async (enabled: boolean) => {
    setAutoLaunchBusy(true);
    setAutoLaunchNotice("");
    setDesktopError("");
    try {
      const res = await setDesktopAutoLaunch(enabled);
      if (appMeta) onAppMetaChange({ ...appMeta, autoLaunch: res.enabled });
      setAutoLaunchNotice(t("autoLaunchSaved"));
    } catch (err) {
      setDesktopError(err instanceof Error ? err.message : String(err));
    } finally {
      setAutoLaunchBusy(false);
    }
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdate(true);
    setUpdateResult(null);
    try {
      setUpdateResult(await checkDesktopUpdates());
    } catch (err) {
      setUpdateResult({
        status: "error",
        currentVersion: appMeta?.version ?? runtimeInfo?.version ?? "0.0.0",
        message: err instanceof Error ? err.message : String(err),
        checkedAt: new Date().toISOString(),
      });
    } finally {
      setCheckingUpdate(false);
    }
  };

  const timezoneSelect = timezoneSelectValue(draft.timezone);
  const customTimezone = timezoneSelect === CUSTOM_TIMEZONE;

  const showStickyBar =
    (dirty || saving) && (tab === "general" || tab === "runtime");
  const awaitingLeave = pendingLeave || pendingTab !== null;

  const generalPanel = (
    <>
      <Field label={t("timezone")} hint={t("timezoneHint")}>
        <select
          className="jk-select"
          value={timezoneSelect}
          data-field="timezone"
          onChange={(event) => {
            const next = event.target.value;
            updateField({ timezone: next === CUSTOM_TIMEZONE ? "" : next });
          }}
        >
          {TIMEZONE_PRESETS.map((zone) => (
            <option key={zone} value={zone}>
              {zone}
            </option>
          ))}
          <option value={CUSTOM_TIMEZONE}>{t("settingsTimezoneCustom")}</option>
        </select>
        {customTimezone ? (
          <input
            className="jk-input"
            type="text"
            autoFocus
            value={draft.timezone}
            placeholder="Asia/Shanghai"
            aria-label={t("settingsTimezoneCustomLabel")}
            aria-invalid={Boolean(errorFor("timezone"))}
            data-field="timezone"
            onChange={(event) => updateField({ timezone: event.target.value })}
          />
        ) : null}
        {errorFor("timezone") ? (
          <span className="jk-field-error">
            {t(errorFor("timezone")!.messageKey)}
          </span>
        ) : null}
      </Field>

      <Field label={t("language")} hint={t("settingsLanguageHint")}>
        <select
          className="jk-select"
          value={normalizeLocale(draft.language) ?? locale}
          data-field="language"
          onChange={(event) => updateField({ language: event.target.value })}
        >
          {SUPPORTED_LOCALES.map((item) => (
            <option key={item.code} value={item.code}>
              {item.label}
            </option>
          ))}
        </select>
      </Field>

      <Field label={t("defaultApiBase")} hint={t("settingsApiBaseHint")}>
        <input
          className="jk-input"
          type="text"
          value={draft.defaultApiBase}
          aria-invalid={Boolean(errorFor("defaultApiBase"))}
          data-field="defaultApiBase"
          onChange={(event) =>
            updateField({ defaultApiBase: event.target.value })
          }
        />
        {errorFor("defaultApiBase") ? (
          <span className="jk-field-error">
            {t(errorFor("defaultApiBase")!.messageKey)}
          </span>
        ) : null}
      </Field>

      <Field label={t("workspaceRoot")} hint={t("workspaceRootHint")}>
        <div className="jk-input-row">
          <input
            className="jk-input"
            type="text"
            value={draft.workspaceRoot}
            placeholder={t("onboardingWorkspaceDefault")}
            data-field="workspaceRoot"
            onChange={(event) =>
              updateField({ workspaceRoot: event.target.value })
            }
          />
          {isElectronBridge() ? (
            <Btn small onClick={() => void handlePickWorkspace()}>
              {t("workspacePickBtn")}
            </Btn>
          ) : null}
          {draft.workspaceRoot ? (
            <Btn small onClick={() => updateField({ workspaceRoot: "" })}>
              {t("workspaceClearBtn")}
            </Btn>
          ) : null}
        </div>
      </Field>
    </>
  );

  const desktopPanel =
    isElectronBridge() && appMeta ? (
      <>
        {appMeta.autoLaunchSupported ? (
          <div className="jk-settings-block">
            <div className="jk-settings-block-head">
              <strong>{t("autoLaunchLabel")}</strong>
              <span className="jk-note">{t("autoLaunchHint")}</span>
            </div>
            <div className="jk-switch-row">
              <Switch
                on={appMeta.autoLaunch}
                disabled={autoLaunchBusy}
                label={t("autoLaunchLabel")}
                onChange={(next) => void handleToggleAutoLaunch(next)}
              />
              {autoLaunchBusy ? <Spinner size={12} label={t("busy")} /> : null}
              {autoLaunchNotice ? (
                <span className="jk-notice">{autoLaunchNotice}</span>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="jk-settings-block">
          <div className="jk-settings-block-head">
            <strong>{t("desktopAppSection")}</strong>
            <span className="jk-note">
              {t("appVersionText", { label: t("appVersionLabel") })}{" "}
              <code className="jk-mono">v{appMeta.version}</code>
            </span>
          </div>
          {updateResult?.status === "up-to-date" ? (
            <span className="jk-notice">
              {t("updateUpToDate", { version: updateResult.currentVersion })}
            </span>
          ) : null}
          {updateResult?.status === "available" ? (
            <span className="jk-notice">
              {t("updateAvailable", {
                latest: updateResult.latestVersion,
                current: updateResult.currentVersion,
              })}
            </span>
          ) : null}
          {updateResult?.status === "error" ? (
            <span className="jk-error">
              {t("updateError", { message: updateResult.message })}
            </span>
          ) : null}
          <div className="jk-actions">
            {updateResult?.status === "available" ? (
              <Btn
                small
                kind="primary"
                onClick={() => void openExternalUrl(updateResult.downloadUrl)}
              >
                {t("updateDownload")}
              </Btn>
            ) : null}
            <Btn
              small
              disabled={checkingUpdate}
              onClick={() => void handleCheckUpdates()}
            >
              {checkingUpdate ? t("checkingUpdates") : t("checkUpdatesBtn")}
            </Btn>
          </div>
          {desktopError ? <p className="jk-error">{desktopError}</p> : null}
        </div>
      </>
    ) : (
      <div className="jk-callout">{t("settingsBrowserOnly")}</div>
    );

  const runtimePanel = (
    <>
      <p className="jk-desc">{t("settingsRuntimeDesc")}</p>

      <details className="jk-debug-info">
        <summary>{t("settingsAdvancedRuntime")}</summary>
        <div className="jk-settings-stack">
          <Field
            label={t("debounceMs")}
            hint={t("settingsDebounceHint", {
              value: formatDurationHuman(Number(draft.debounceMs) || 0, locale),
            })}
          >
            <input
              className="jk-input"
              type="number"
              min={0}
              step={100}
              value={Number.isFinite(draft.debounceMs) ? draft.debounceMs : 0}
              aria-invalid={Boolean(errorFor("debounceMs"))}
              data-field="debounceMs"
              onChange={(event) =>
                updateField({ debounceMs: Number(event.target.value) })
              }
            />
            {errorFor("debounceMs") ? (
              <span className="jk-field-error">
                {t(errorFor("debounceMs")!.messageKey)}
              </span>
            ) : null}
          </Field>

          <Field
            label={t("chunkPauseMs")}
            hint={t("settingsChunkPauseHint", {
              value: formatDurationHuman(
                Number(draft.chunkPauseMs) || 0,
                locale,
              ),
            })}
          >
            <input
              className="jk-input"
              type="number"
              min={0}
              step={50}
              value={
                Number.isFinite(draft.chunkPauseMs) ? draft.chunkPauseMs : 0
              }
              aria-invalid={Boolean(errorFor("chunkPauseMs"))}
              data-field="chunkPauseMs"
              onChange={(event) =>
                updateField({ chunkPauseMs: Number(event.target.value) })
              }
            />
            {errorFor("chunkPauseMs") ? (
              <span className="jk-field-error">
                {t(errorFor("chunkPauseMs")!.messageKey)}
              </span>
            ) : null}
          </Field>

          <Field
            label={t("backlogThresholdMs")}
            hint={t("settingsBacklogHint", {
              value: formatDurationHuman(
                Number(draft.backlogThresholdMs) || 0,
                locale,
              ),
            })}
          >
            <input
              className="jk-input"
              type="number"
              min={60_000}
              step={60_000}
              value={
                Number.isFinite(draft.backlogThresholdMs)
                  ? draft.backlogThresholdMs
                  : 0
              }
              aria-invalid={Boolean(errorFor("backlogThresholdMs"))}
              data-field="backlogThresholdMs"
              onChange={(event) =>
                updateField({ backlogThresholdMs: Number(event.target.value) })
              }
            />
            {errorFor("backlogThresholdMs") ? (
              <span className="jk-field-error">
                {t(errorFor("backlogThresholdMs")!.messageKey)}
              </span>
            ) : null}
          </Field>
        </div>
      </details>

      <details className="jk-debug-info jk-debug-block">
        <summary>{t("runtimeInfo")}</summary>
        {runtimeInfo ? (
          <div className="jk-settings-stack">
            <div className="jk-kv">
              <span>{t("runtimePid")}</span>
              <code className="jk-mono jk-num">{runtimeInfo.pid}</code>
            </div>
            <div className="jk-kv">
              <span>{t("runtimeHome")}</span>
              <code className="jk-mono">{runtimeInfo.homeDir}</code>
            </div>
            <div className="jk-kv">
              <span>{t("runtimeUptime")}</span>
              <span className="jk-mono jk-num">
                {formatDurationHuman(runtimeInfo.uptimeSec * 1000, locale)}
              </span>
            </div>
            <div className="jk-kv">
              <span>{t("appVersionLabel")}</span>
              <code className="jk-mono">
                v{runtimeInfo.version ?? appMeta?.version ?? "—"}
              </code>
            </div>
          </div>
        ) : (
          <p className="jk-note">{t("settingsRuntimeUnavailable")}</p>
        )}
      </details>
    </>
  );

  const costPanel =
    accountLabel && cost ? (
      <>
        <div className="jk-settings-block">
          <span className="jk-note">
            {t("settingsCostAccount", { name: accountLabel })}
          </span>
          <span className="jk-num">{cost.date}</span>
        </div>

        <div className="jk-cost-metric">
          <div className="jk-cost-head">
            <span>{t("settingsCostCalls")}</span>
            <span className="jk-num">
              {formatNumber(cost.calls, locale)} /{" "}
              {formatNumber(cost.dailyCallCap, locale)}
            </span>
          </div>
          <div
            className="jk-cost-bar"
            role="progressbar"
            aria-label={t("settingsCostCalls")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(
              usagePercent(cost.calls, cost.dailyCallCap),
            )}
          >
            <span
              style={{
                width: `${usagePercent(cost.calls, cost.dailyCallCap)}%`,
              }}
            />
          </div>
        </div>

        <div className="jk-cost-metric">
          <div className="jk-cost-head">
            <span>{t("settingsCostSpend")}</span>
            <span className="jk-num">
              {formatCurrencyUsd(Number(cost.spentUsd ?? 0), locale, 4)} /{" "}
              {formatCurrencyUsd(Number(cost.dailyBudgetUsd ?? 0), locale, 2)}
            </span>
          </div>
          <div
            className="jk-cost-bar"
            role="progressbar"
            aria-label={t("settingsCostSpend")}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(
              usagePercent(cost.spentUsd, cost.dailyBudgetUsd),
            )}
          >
            <span
              style={{
                width: `${usagePercent(cost.spentUsd, cost.dailyBudgetUsd)}%`,
              }}
            />
          </div>
        </div>

        <p className="jk-note">{t("settingsCostReadOnly")}</p>
      </>
    ) : (
      <p className="jk-note">{t("settingsCostEmpty")}</p>
    );

  return (
    <section className="jk-settings" aria-label={t("settingsPageTitle")}>
      <header className="jk-settings-head">
        <div>
          <h2>{t("settingsPageTitle")}</h2>
          <p className="jk-desc">{t("settingsPageDesc")}</p>
        </div>
        {dirty ? (
          <span className="jk-badge warn jk-settings-dirty">
            <span className="jk-dot warn" aria-hidden="true" />
            {t("settingsUnsaved")}
          </span>
        ) : null}
      </header>

      <nav
        className="jk-tabs"
        role="tablist"
        aria-label={t("settingsPageTitle")}
      >
        {SETTINGS_TABS.map((key, index) => {
          const tabDirty = isSettingsTabDirty(draft, config, key, locale);
          return (
            <button
              key={key}
              ref={(element) => {
                tabRefs.current[index] = element;
              }}
              type="button"
              role="tab"
              id={`settings-tab-${key}`}
              aria-selected={tab === key}
              aria-controls="settings-panel"
              tabIndex={tab === key ? 0 : -1}
              className={cx("jk-tab", tab === key && "is-active")}
              title={tabDirty ? t("settingsUnsaved") : undefined}
              onClick={() => selectTab(key)}
              onKeyDown={(event) => onTabKeyDown(event, index)}
            >
              {t(TAB_LABEL[key])}
              {tabDirty ? (
                <span
                  className="jk-tab-dot"
                  aria-hidden="true"
                  title={t("settingsUnsaved")}
                />
              ) : null}
              {tabDirty ? (
                <span className="jk-visually-hidden">
                  {t("settingsUnsaved")}
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      {awaitingLeave ? (
        <InlineConfirm
          message={t("settingsLeaveConfirm")}
          confirmLabel={t("settingsLeaveDiscard")}
          cancelLabel={t("settingsLeaveStay")}
          onConfirm={confirmSwitch}
          onCancel={cancelSwitch}
        />
      ) : null}

      <div
        ref={panelRef}
        className="jk-settings-panel"
        role="tabpanel"
        id="settings-panel"
        aria-labelledby={`settings-tab-${tab}`}
      >
        {config === null ? (
          <div
            className="jk-settings-skeleton"
            role="status"
            aria-label={t("loadingWorkspace")}
          >
            <Skeleton height={34} />
            <Skeleton height={34} />
            <Skeleton height={34} />
            <Skeleton height={34} />
          </div>
        ) : tab === "general" ? (
          generalPanel
        ) : tab === "desktop" ? (
          desktopPanel
        ) : tab === "runtime" ? (
          runtimePanel
        ) : (
          costPanel
        )}
      </div>

      {showStickyBar ? (
        <div
          className="jk-sticky-bar"
          role="region"
          aria-label={t("settingsUnsaved")}
        >
          <div className="jk-sticky-status">
            <span className="jk-dot warn" aria-hidden="true" />
            <span>{t("settingsUnsaved")}</span>
            {notice ? <span className="jk-notice">{notice}</span> : null}
          </div>
          <div className="jk-sticky-actions">
            <Btn disabled={saving} onClick={discardDraft}>
              {t("settingsDiscard")}
            </Btn>
            <Btn
              kind="primary"
              disabled={saving}
              onClick={() => void handleSave()}
            >
              {saving ? <Spinner size={12} label={t("busy")} /> : null}
              {saving ? t("busy") : t("save")}
            </Btn>
          </div>
        </div>
      ) : notice ? (
        <p className="jk-notice" role="status">
          {notice}
        </p>
      ) : null}

      {error ? (
        <p className="jk-error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
