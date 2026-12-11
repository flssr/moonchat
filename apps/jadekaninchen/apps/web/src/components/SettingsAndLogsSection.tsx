import { useEffect, useState } from 'react';
import {
  apiRequest,
  checkDesktopUpdates,
  isElectronBridge,
  openExternalUrl,
  pickDesktopDirectory,
  setDesktopAutoLaunch,
} from '../api.js';
import type { CostSummary, DesktopAppMeta, GlobalConfig, UpdateCheckResult } from '../types.js';
import { Btn, Card, Field, Switch, type Translator } from './ui.js';

export function SettingsCard({
  t,
  config,
  cost,
  appMeta,
  runtimeInfo,
  onAppMetaChange,
  onSaved,
}: {
  t: Translator;
  config: GlobalConfig | null;
  cost: CostSummary | null;
  appMeta: DesktopAppMeta | null;
  runtimeInfo?: { pid: number; homeDir: string; uptimeSec: number } | null;
  onAppMetaChange?: (next: DesktopAppMeta) => void;
  onSaved: () => Promise<void>;
}) {
  const [draft, setDraft] = useState({
    timezone: config?.timezone ?? 'Asia/Shanghai',
    language: config?.language ?? 'zh-CN',
    defaultApiBase: config?.defaultApiBase ?? 'https://api.mondchat.com',
    workspaceRoot: config?.workspaceRoot ?? '',
    debounceMs: config?.debounceMs ?? 3000,
    chunkPauseMs: config?.chunkPauseMs ?? 400,
    backlogThresholdMs: config?.backlogThresholdMs ?? 1_800_000,
  });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [autoLaunchBusy, setAutoLaunchBusy] = useState(false);
  const [autoLaunchNotice, setAutoLaunchNotice] = useState('');
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updateResult, setUpdateResult] = useState<UpdateCheckResult | null>(null);

  useEffect(() => {
    if (!config) return;
    setDraft({
      timezone: config.timezone,
      language: config.language,
      defaultApiBase: config.defaultApiBase,
      workspaceRoot: config.workspaceRoot ?? '',
      debounceMs: config.debounceMs,
      chunkPauseMs: config.chunkPauseMs,
      backlogThresholdMs: config.backlogThresholdMs,
    });
  }, [
    config?.timezone,
    config?.language,
    config?.defaultApiBase,
    config?.workspaceRoot,
    config?.debounceMs,
    config?.chunkPauseMs,
    config?.backlogThresholdMs,
  ]);

  const handleToggleAutoLaunch = async (enabled: boolean) => {
    setAutoLaunchBusy(true);
    setAutoLaunchNotice('');
    setError('');
    try {
      const res = await setDesktopAutoLaunch(enabled);
      if (appMeta) {
        onAppMetaChange?.({ ...appMeta, autoLaunch: res.enabled });
      }
      setAutoLaunchNotice(t('autoLaunchSaved'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setAutoLaunchBusy(false);
    }
  };

  const handleCheckUpdates = async () => {
    setCheckingUpdate(true);
    setUpdateResult(null);
    try {
      const res = await checkDesktopUpdates();
      setUpdateResult(res);
    } catch (err) {
      setUpdateResult({
        status: 'error',
        currentVersion: appMeta?.version ?? '0.0.0',
        message: err instanceof Error ? err.message : String(err),
        checkedAt: new Date().toISOString(),
      });
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handlePickWorkspace = async () => {
    const picked = await pickDesktopDirectory(draft.workspaceRoot || undefined);
    if (!picked.canceled && picked.path) {
      setDraft((prev) => ({ ...prev, workspaceRoot: picked.path }));
    }
  };

  const handleSave = async () => {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await apiRequest('/api/config', {
        method: 'PUT',
        body: {
          timezone: draft.timezone,
          language: draft.language,
          defaultApiBase: draft.defaultApiBase,
          workspaceRoot: draft.workspaceRoot.trim(),
          debounceMs: Number(draft.debounceMs),
          chunkPauseMs: Number(draft.chunkPauseMs),
          backlogThresholdMs: Number(draft.backlogThresholdMs),
        },
      });
      setNotice(t('settingsSaved'));
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title={t('settingsTitle')} desc={t('settingsDesc')} className="jk-span2">
      {isElectronBridge() && appMeta ? (
        <div
          className="jk-callout"
          style={{ display: 'grid', gap: 10, marginBottom: 14 }}
        >
          <strong>{t('desktopAppSection')}</strong>
          {appMeta.autoLaunchSupported ? (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 12,
                flexWrap: 'wrap',
              }}
            >
              <div>
                <div>{t('autoLaunchLabel')}</div>
                <div className="jk-note">{t('autoLaunchHint')}</div>
              </div>
              <div className="jk-switch-row">
                <Switch
                  on={appMeta.autoLaunch}
                  disabled={autoLaunchBusy}
                  label={t('autoLaunchLabel')}
                  onChange={(next) => void handleToggleAutoLaunch(next)}
                />
                {autoLaunchNotice ? <span className="jk-notice">{autoLaunchNotice}</span> : null}
              </div>
            </div>
          ) : null}

          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: 12,
              flexWrap: 'wrap',
            }}
          >
            <div>
              <span>
                {t('appVersionLabel')}：<code>v{appMeta.version}</code>
              </span>
              {updateResult ? (
                <div style={{ marginTop: 4 }}>
                  {updateResult.status === 'up-to-date' ? (
                    <span className="jk-notice">
                      {t('updateUpToDate', { version: updateResult.currentVersion })}
                    </span>
                  ) : null}
                  {updateResult.status === 'available' ? (
                    <span className="jk-notice">
                      {t('updateAvailable', {
                        latest: updateResult.latestVersion,
                        current: updateResult.currentVersion,
                      })}
                    </span>
                  ) : null}
                  {updateResult.status === 'error' ? (
                    <span className="jk-error">
                      {t('updateError', { message: updateResult.message })}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
            <div className="jk-actions">
              {updateResult?.status === 'available' ? (
                <Btn
                  small
                  kind="primary"
                  onClick={() => void openExternalUrl(updateResult.downloadUrl)}
                >
                  {t('updateDownload')}
                </Btn>
              ) : null}
              <Btn small disabled={checkingUpdate} onClick={() => void handleCheckUpdates()}>
                {checkingUpdate ? t('checkingUpdates') : t('checkUpdatesBtn')}
              </Btn>
            </div>
          </div>
        </div>
      ) : null}

      <div className="jk-form">
        <Field label={t('timezone')} hint={t('timezoneHint')}>
          <input
            className="jk-input"
            type="text"
            value={draft.timezone}
            onChange={(e) => setDraft({ ...draft, timezone: e.target.value })}
          />
        </Field>
        <Field label={t('language')}>
          <select
            className="jk-select"
            value={draft.language}
            onChange={(e) => setDraft({ ...draft, language: e.target.value })}
          >
            <option value="zh-CN">中文 (zh-CN)</option>
            <option value="en-US">English (en-US)</option>
          </select>
        </Field>
        <Field label={t('defaultApiBase')} wide>
          <input
            className="jk-input"
            type="text"
            value={draft.defaultApiBase}
            onChange={(e) => setDraft({ ...draft, defaultApiBase: e.target.value })}
          />
        </Field>
        <Field label={t('workspaceRoot')} hint={t('workspaceRootHint')} wide>
          <div className="jk-actions">
            <input
              className="jk-input"
              type="text"
              style={{ flex: 1 }}
              value={draft.workspaceRoot}
              placeholder={t('onboardingWorkspaceDefault')}
              onChange={(e) => setDraft({ ...draft, workspaceRoot: e.target.value })}
            />
            {isElectronBridge() ? (
              <Btn onClick={() => void handlePickWorkspace()}>{t('workspacePickBtn')}</Btn>
            ) : null}
            {draft.workspaceRoot ? (
              <Btn onClick={() => setDraft({ ...draft, workspaceRoot: '' })}>
                {t('workspaceClearBtn')}
              </Btn>
            ) : null}
          </div>
        </Field>
        <Field label={t('debounceMs')}>
          <input
            className="jk-input"
            type="number"
            min={0}
            value={draft.debounceMs}
            onChange={(e) => setDraft({ ...draft, debounceMs: Number(e.target.value) })}
          />
        </Field>
        <Field label={t('chunkPauseMs')}>
          <input
            className="jk-input"
            type="number"
            min={0}
            value={draft.chunkPauseMs}
            onChange={(e) => setDraft({ ...draft, chunkPauseMs: Number(e.target.value) })}
          />
        </Field>
        <Field label={t('backlogThresholdMs')} wide>
          <input
            className="jk-input"
            type="number"
            min={60_000}
            value={draft.backlogThresholdMs}
            onChange={(e) => setDraft({ ...draft, backlogThresholdMs: Number(e.target.value) })}
          />
        </Field>
      </div>

      {runtimeInfo ? (
        <details className="jk-debug-info">
          <summary>{t('runtimeInfo')}</summary>
          <div className="jk-kv">
            <span>{t('runtimePid')}</span>
            <code className="jk-mono">{runtimeInfo.pid}</code>
          </div>
          <div className="jk-kv">
            <span>{t('runtimeHome')}</span>
            <code className="jk-mono">{runtimeInfo.homeDir}</code>
          </div>
          <div className="jk-kv">
            <span>{t('runtimeUptime')}</span>
            <span className="jk-mono">
              {t('runtimeUptimeValue', { sec: Math.floor(runtimeInfo.uptimeSec) })}
            </span>
          </div>
        </details>
      ) : null}

      {cost ? (
        <div className="jk-callout">
          <strong>{t('costTitle')}：</strong>
          <span>
            {t('costSummary', {
              calls: cost.calls,
              cap: cost.dailyCallCap,
              spent: Number(cost.spentUsd ?? 0).toFixed(4),
              budget: Number(cost.dailyBudgetUsd ?? 0).toFixed(2),
            })}
          </span>
        </div>
      ) : null}

      <div className="jk-actions">
        <Btn kind="primary" disabled={busy} onClick={() => void handleSave()}>
          {busy ? t('busy') : t('save')}
        </Btn>
        {notice ? <span className="jk-notice">{notice}</span> : null}
      </div>
      {error ? <p className="jk-error">{error}</p> : null}
    </Card>
  );
}
