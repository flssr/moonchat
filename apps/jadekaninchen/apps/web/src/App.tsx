import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  apiRequest,
  AuthRequiredError,
  bootstrapControlToken,
  getDesktopAppMeta,
  isElectronBridge,
  setStoredToken,
} from './api.js';
import { AccountsSection } from './components/AccountsSection.js';
import { ConnectionCard, MoodCard } from './components/ConnectionAndMoodSection.js';
import { ConversationsSection } from './components/ConversationsSection.js';
import { GroupPolicyCard, ProactiveCard } from './components/GroupAndProactiveSection.js';
import { MemoryEditorCard, PersonaEditorCard } from './components/MemoryAndPersonaSection.js';
import { OnboardingWizard } from './components/OnboardingWizard.js';
import { PresetsSection } from './components/PresetsSection.js';
import { LogsCard, SettingsCard } from './components/SettingsAndLogsSection.js';
import {
  Btn,
  Card,
  Field,
  moodIcon,
  moodLabelKey,
  RabbitIcon,
  StateBadge,
} from './components/ui.js';
import { createTranslator, type LocaleCode } from './locale/index.js';
import type {
  ConversationItem,
  CostSummary,
  DesktopAppMeta,
  GlobalConfig,
  LogEntry,
  MoodResponse,
  PersonasResponse,
  PresetItem,
  ProactiveResponse,
  StatusResponse,
} from './types.js';

const ACCOUNT_STORAGE_KEY = 'jadekaninchen.account';
const LOCALE_STORAGE_KEY = 'jadekaninchen.locale';

export function App() {
  const [locale, setLocale] = useState<LocaleCode>(() => {
    try {
      return window.localStorage.getItem(LOCALE_STORAGE_KEY) === 'en' ? 'en' : 'zh';
    } catch {
      return 'zh';
    }
  });
  const t = useMemo(() => createTranslator(locale), [locale]);

  const [authNeeded, setAuthNeeded] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [authError, setAuthError] = useState('');

  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [appMeta, setAppMeta] = useState<DesktopAppMeta | null>(null);
  const [presets, setPresets] = useState<PresetItem[]>([]);
  const [globalConfig, setGlobalConfig] = useState<GlobalConfig | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logAccountFilter, setLogAccountFilter] = useState('');

  const [selectedAccountId, setSelectedAccountId] = useState<string>(() => {
    try {
      return window.localStorage.getItem(ACCOUNT_STORAGE_KEY) || '';
    } catch {
      return '';
    }
  });

  const [conversations, setConversations] = useState<ConversationItem[]>([]);
  const [memoryConversations, setMemoryConversations] = useState<string[]>([]);
  const [moodData, setMoodData] = useState<MoodResponse | null>(null);
  const [personasData, setPersonasData] = useState<PersonasResponse | null>(null);
  const [proactiveData, setProactiveData] = useState<ProactiveResponse | null>(null);
  const [costData, setCostData] = useState<CostSummary | null>(null);
  const [requestedMemoryConv, setRequestedMemoryConv] = useState('');
  const [forceOnboarding, setForceOnboarding] = useState(false);
  const [globalError, setGlobalError] = useState('');
  const [globalNotice, setGlobalNotice] = useState('');

  useEffect(() => {
    bootstrapControlToken();
    if (isElectronBridge()) {
      void getDesktopAppMeta()
        .then((meta) => setAppMeta(meta))
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, locale);
    } catch {
      // ignore
    }
  }, [locale]);

  useEffect(() => {
    try {
      if (selectedAccountId) {
        window.localStorage.setItem(ACCOUNT_STORAGE_KEY, selectedAccountId);
      }
    } catch {
      // ignore
    }
  }, [selectedAccountId]);

  const refreshCore = useCallback(async () => {
    try {
      const logQs = logAccountFilter
        ? `?limit=200&accountId=${encodeURIComponent(logAccountFilter)}`
        : '?limit=200';
      const [statusRes, presetsRes, configRes, logsRes] = await Promise.all([
        apiRequest<StatusResponse>('/api/status'),
        apiRequest<{ presets: PresetItem[] }>('/api/presets'),
        apiRequest<{ config: GlobalConfig }>('/api/config'),
        apiRequest<{ logs: LogEntry[] }>(`/api/logs${logQs}`),
      ]);

      setAuthNeeded(false);
      setAuthError('');
      setGlobalError('');
      setStatus(statusRes);
      setPresets(presetsRes.presets ?? []);
      setGlobalConfig(configRes.config ?? null);
      setLogs(logsRes.logs ?? []);

      const list = statusRes.accounts ?? [];
      setSelectedAccountId((prev) => {
        if (prev && list.some((a) => a.id === prev)) return prev;
        return list[0]?.id ?? '';
      });
    } catch (err) {
      if (err instanceof AuthRequiredError) {
        setAuthNeeded(true);
        return;
      }
      setGlobalError(err instanceof Error ? err.message : String(err));
    }
  }, [logAccountFilter]);

  const refreshAccountDetails = useCallback(async (accId: string) => {
    if (!accId) {
      setConversations([]);
      setMemoryConversations([]);
      setMoodData(null);
      setPersonasData(null);
      setProactiveData(null);
      setCostData(null);
      return;
    }
    try {
      const encoded = encodeURIComponent(accId);
      const [convRes, memRes, moodRes, personaRes, proRes, costRes] = await Promise.all([
        apiRequest<{ conversations: ConversationItem[] }>(`/api/accounts/${encoded}/conversations`),
        apiRequest<{ conversations: string[] }>(`/api/accounts/${encoded}/memory`).catch(() => ({
          conversations: [],
        })),
        apiRequest<MoodResponse>(`/api/accounts/${encoded}/mood`).catch(() => null),
        apiRequest<PersonasResponse>(`/api/accounts/${encoded}/personas`).catch(() => null),
        apiRequest<ProactiveResponse>(`/api/accounts/${encoded}/proactive`).catch(() => null),
        apiRequest<{ cost: CostSummary }>(`/api/accounts/${encoded}/cost`).catch(() => null),
      ]);
      setConversations(convRes.conversations ?? []);
      const memKeys = new Set<string>([
        ...(memRes.conversations ?? []),
        ...(convRes.conversations ?? []).map((c) => c.conversationKey),
      ]);
      setMemoryConversations([...memKeys].sort());
      setMoodData(moodRes);
      setPersonasData(personaRes);
      setProactiveData(proRes);
      setCostData(costRes?.cost ?? null);
    } catch (err) {
      if (err instanceof AuthRequiredError) {
        setAuthNeeded(true);
      }
    }
  }, []);

  const refreshAll = useCallback(
    async (nextSelectedId?: string) => {
      if (nextSelectedId !== undefined) {
        setSelectedAccountId(nextSelectedId);
      }
      await refreshCore();
      const targetId = nextSelectedId !== undefined ? nextSelectedId : selectedAccountId;
      if (targetId) {
        await refreshAccountDetails(targetId);
      }
    },
    [refreshCore, refreshAccountDetails, selectedAccountId],
  );

  useEffect(() => {
    void refreshCore();
    const timer = window.setInterval(() => {
      void refreshCore();
    }, 4000);
    return () => window.clearInterval(timer);
  }, [refreshCore]);

  useEffect(() => {
    if (authNeeded || !selectedAccountId) return;
    void refreshAccountDetails(selectedAccountId);
    const timer = window.setInterval(() => {
      void refreshAccountDetails(selectedAccountId);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [authNeeded, selectedAccountId, refreshAccountDetails]);

  const handleUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    setStoredToken(tokenInput);
    try {
      await refreshCore();
      setTokenInput('');
    } catch (err) {
      setAuthError(t('authInvalid', { message: err instanceof Error ? err.message : String(err) }));
    }
  };

  const accounts = status?.accounts ?? [];
  const currentAccount = accounts.find((a) => a.id === selectedAccountId) ?? null;
  const totalUnread = conversations.reduce((sum, c) => sum + (c.unreadCount || 0), 0);
  const currentStats = currentAccount?.runtime.stats;
  const showOnboarding = forceOnboarding || (status !== null && accounts.length === 0);

  return (
    <div className="jk-root">
      <div className="jk-wrap">
        <header className="jk-hero">
          <div className="jk-logo">
            <RabbitIcon size={28} />
          </div>
          <div className="jk-hero-main">
            <div className="jk-hero-top">
              <h1>{t('title')}</h1>
              {isElectronBridge() ? (
                appMeta ? <span className="jk-note">v{appMeta.version}</span> : null
              ) : status ? (
                <span className="jk-note">
                  PID {status.pid} · {Math.floor(status.uptimeSec)}s
                </span>
              ) : null}
            </div>
            <p className="jk-hero-sub">{t('subtitle')}</p>
            {currentAccount ? (
              <div className="jk-pills">
                <span className="jk-pill">🤖 {currentAccount.label}</span>
                <StateBadge state={currentAccount.runtime.syncState} />
                <span className="jk-pill">🐰 {currentAccount.persona || 'default'}</span>
                {moodData ? (
                  <span className="jk-pill">
                    {moodIcon(moodData.mood.level)} {t(moodLabelKey(moodData.mood.level))} (
                    {moodData.mood.value})
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
          <div className="jk-hero-right">
            <Btn small onClick={() => setLocale((l) => (l === 'zh' ? 'en' : 'zh'))}>
              {locale === 'zh' ? 'EN' : '中文'}
            </Btn>
            <Btn small onClick={() => void refreshAll()}>
              {t('refresh')}
            </Btn>
            {!isElectronBridge() && !authNeeded ? (
              <Btn
                small
                onClick={() => {
                  setStoredToken('');
                  setAuthNeeded(true);
                  setStatus(null);
                }}
              >
                {t('authLogout')}
              </Btn>
            ) : null}
          </div>
        </header>

        {globalError ? <p className="jk-error">{globalError}</p> : null}
        {globalNotice ? <p className="jk-notice">{globalNotice}</p> : null}

        {authNeeded ? (
          <Card title={t('authTitle')} desc={t('authDesc')} highlight>
            <form id="authForm" className="jk-form" onSubmit={(e) => void handleUnlock(e)}>
              <Field label={t('authLabel')} wide>
                <input
                  className="jk-input"
                  type="password"
                  required
                  value={tokenInput}
                  placeholder={t('authPlaceholder')}
                  onChange={(e) => setTokenInput(e.target.value)}
                />
              </Field>
              <div className="jk-field wide jk-actions">
                <Btn type="submit" kind="primary">
                  {t('authUnlock')}
                </Btn>
              </div>
            </form>
            {authError ? <p className="jk-error">{authError}</p> : null}
          </Card>
        ) : (
          <>
            {showOnboarding ? (
              <OnboardingWizard
                t={t}
                presets={presets}
                defaultApiBase={globalConfig?.defaultApiBase ?? 'https://api.mondchat.com'}
                defaultWorkspaceRoot={globalConfig?.workspaceRoot ?? ''}
                canDismiss={accounts.length > 0}
                onDismiss={() => setForceOnboarding(false)}
                onCreated={async (accId, startErr) => {
                  setForceOnboarding(false);
                  if (startErr) {
                    setGlobalError(startErr);
                  } else {
                    setGlobalNotice(t('accountAdded'));
                  }
                  await refreshAll(accId);
                }}
              />
            ) : null}

            <AccountsSection
              t={t}
              accounts={accounts}
              selectedId={selectedAccountId}
              presets={presets}
              personas={personasData?.personas ?? [{ id: 'default', name: 'Jadekaninchen', content: '' }]}
              defaultApiBase={globalConfig?.defaultApiBase ?? 'https://api.mondchat.com'}
              onSelect={(id) => {
                setSelectedAccountId(id);
                setGlobalNotice('');
                setGlobalError('');
              }}
              onChanged={(nextId) => refreshAll(nextId)}
              onOpenOnboarding={() => setForceOnboarding(true)}
            />

            {currentAccount ? (
              <>
                <div className="jk-stats">
                  <div className="jk-stat">
                    <b>{conversations.length}</b>
                    <span>{t('statsConversations')}</span>
                  </div>
                  <div className="jk-stat">
                    <b>{totalUnread}</b>
                    <span>{t('statsUnread')}</span>
                  </div>
                  <div className="jk-stat">
                    <b>
                      {currentStats
                        ? `${currentStats.inboundReceived} / ${currentStats.outboundSent}`
                        : '0 / 0'}
                    </b>
                    <span>{t('statsMessages')}</span>
                  </div>
                  <div className="jk-stat">
                    <b>
                      {costData ? `${costData.calls} / ${costData.dailyCallCap}` : '0'}
                    </b>
                    <span>{t('statsCost')}</span>
                  </div>
                </div>

                <div className="jk-grid">
                  <ConnectionCard
                    t={t}
                    account={currentAccount}
                    onChanged={() => refreshAll()}
                  />
                  <MoodCard
                    t={t}
                    accountId={currentAccount.id}
                    moodData={moodData}
                    onUpdated={() => refreshAccountDetails(currentAccount.id)}
                  />
                  <GroupPolicyCard
                    t={t}
                    account={currentAccount}
                    onSaved={() => refreshAll()}
                  />
                  <ProactiveCard
                    t={t}
                    accountId={currentAccount.id}
                    proactiveData={proactiveData}
                    onSaved={() => refreshAccountDetails(currentAccount.id)}
                  />
                  <ConversationsSection
                    t={t}
                    conversations={conversations}
                    onSelectMemoryConv={(convKey) => {
                      setRequestedMemoryConv(convKey);
                      document.getElementById('memory-section')?.scrollIntoView({ behavior: 'smooth' });
                    }}
                  />
                  <MemoryEditorCard
                    t={t}
                    accountId={currentAccount.id}
                    conversations={memoryConversations}
                    requestedConvKey={requestedMemoryConv}
                    onClearRequested={() => setRequestedMemoryConv('')}
                  />
                  <PersonaEditorCard
                    t={t}
                    accountId={currentAccount.id}
                    personasData={personasData}
                    onChanged={() => refreshAll()}
                  />
                </div>
              </>
            ) : null}

            <div className="jk-grid">
              <PresetsSection t={t} presets={presets} onChanged={() => refreshAll()} />
              <SettingsCard
                t={t}
                config={globalConfig}
                cost={costData}
                appMeta={appMeta}
                onAppMetaChange={setAppMeta}
                onSaved={() => refreshCore()}
              />
              <LogsCard
                t={t}
                accounts={accounts}
                logs={logs}
                accountFilter={logAccountFilter}
                onAccountFilterChange={setLogAccountFilter}
                onRefresh={() => void refreshCore()}
              />
            </div>
          </>
        )}
      </div>
    </div>
  );
}
