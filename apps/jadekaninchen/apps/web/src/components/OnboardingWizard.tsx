import { useMemo, useState } from 'react';
import { apiRequest, isElectronBridge, pickDesktopDirectory } from '../api.js';
import type { PresetItem } from '../types.js';
import { Btn, Card, cx, Field, type Translator } from './ui.js';

export function OnboardingWizard({
  t,
  presets,
  defaultApiBase,
  defaultWorkspaceRoot,
  onCreated,
  onDismiss,
  canDismiss,
}: {
  t: Translator;
  presets: PresetItem[];
  defaultApiBase: string;
  defaultWorkspaceRoot?: string;
  onCreated: (accountId: string, startError?: string | null) => Promise<void>;
  onDismiss?: () => void;
  canDismiss: boolean;
}) {
  const [step, setStep] = useState<1 | 2 | 3 | 4 | 5>(1);
  const [label, setLabel] = useState('');
  const [accountKey, setAccountKey] = useState('');
  const [apiBase, setApiBase] = useState(defaultApiBase || 'https://api.mondchat.com');
  const [workMode, setWorkMode] = useState<'acp' | 'direct-llm'>('acp');
  const [workspaceRoot, setWorkspaceRoot] = useState(defaultWorkspaceRoot || '');
  const [presetId, setPresetId] = useState(presets[0]?.id ?? 'opencode-acp');
  const [llmApiKey, setLlmApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const modePresets = useMemo(() => {
    const filtered = presets.filter((p) => p.type === workMode);
    return filtered.length > 0 ? filtered : presets;
  }, [presets, workMode]);

  const selectedPreset =
    modePresets.find((p) => p.id === presetId) ?? modePresets[0] ?? presets[0];

  const handleSelectWorkMode = (nextMode: 'acp' | 'direct-llm') => {
    setWorkMode(nextMode);
    const firstMatch = presets.find((p) => p.type === nextMode);
    if (firstMatch) {
      setPresetId(firstMatch.id);
    }
  };

  const handlePickWorkspace = async () => {
    const picked = await pickDesktopDirectory(workspaceRoot || undefined);
    if (!picked.canceled && picked.path) {
      setWorkspaceRoot(picked.path);
    }
  };

  const handleFinish = async () => {
    if (!label.trim() || !accountKey.trim()) {
      setError(t('accountKeyHint'));
      setStep(1);
      return;
    }
    setBusy(true);
    setError('');
    try {
      // Save optional ACP workspace root before starting the account.
      if (workspaceRoot.trim() !== (defaultWorkspaceRoot ?? '').trim()) {
        await apiRequest('/api/config', {
          method: 'PUT',
          body: { workspaceRoot: workspaceRoot.trim() },
        });
      }

      const res = await apiRequest<{
        account: { id: string };
        startError?: { title?: string; suggestion?: string } | null;
      }>('/api/accounts', {
        method: 'POST',
        body: {
          label: label.trim(),
          accountKey: accountKey.trim(),
          presetId: selectedPreset?.id ?? presetId,
          apiBase: apiBase.trim() || undefined,
          llmApiKey: llmApiKey.trim() || undefined,
          autoStart: true,
        },
      });
      const startMsg = res.startError?.title
        ? `${res.startError.title} — ${res.startError.suggestion ?? ''}`
        : null;
      await onCreated(res.account.id, startMsg);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title={t('onboardingTitle')}
      desc={t('onboardingDesc')}
      highlight
      className="jk-span2"
      right={
        canDismiss && onDismiss ? (
          <Btn small onClick={onDismiss}>
            {t('close')}
          </Btn>
        ) : null
      }
    >
      <div className="jk-steps-bar">
        <div className={cx('jk-step-box', step === 1 && 'active')}>
          <strong>{t('onboardingStep1Title')}</strong>
          <span>{t('onboardingStep1Desc')}</span>
        </div>
        <div className={cx('jk-step-box', step === 2 && 'active')}>
          <strong>{t('onboardingStep2Title')}</strong>
          <span>{t('onboardingStep2Desc')}</span>
        </div>
        <div className={cx('jk-step-box', step === 3 && 'active')}>
          <strong>{t('onboardingStep3Title')}</strong>
          <span>{t('onboardingStep3Desc')}</span>
        </div>
        <div className={cx('jk-step-box', step === 4 && 'active')}>
          <strong>{t('onboardingStep4Title')}</strong>
          <span>{t('onboardingStep4Desc')}</span>
        </div>
        <div className={cx('jk-step-box', step === 5 && 'active')}>
          <strong>{t('onboardingStep5Title')}</strong>
          <span>{t('onboardingStep5Desc')}</span>
        </div>
      </div>

      {step === 1 ? (
        <div className="jk-form">
          <Field label={t('accountName')}>
            <input
              className="jk-input"
              type="text"
              value={label}
              placeholder={t('accountNamePlaceholder')}
              onChange={(e) => setLabel(e.target.value)}
            />
          </Field>
          <Field label={t('accountKey')} hint={t('accountKeyHint')}>
            <input
              className="jk-input"
              type="password"
              value={accountKey}
              placeholder="mc_agent_..."
              onChange={(e) => setAccountKey(e.target.value)}
            />
          </Field>
          <Field label={t('accountApiBase')} wide>
            <input
              className="jk-input"
              type="text"
              value={apiBase}
              onChange={(e) => setApiBase(e.target.value)}
            />
          </Field>
          <div className="jk-field wide jk-actions">
            <Btn
              kind="primary"
              disabled={!label.trim() || !accountKey.trim()}
              onClick={() => {
                setError('');
                setStep(2);
              }}
            >
              {t('onboardingNext')} →
            </Btn>
          </div>
        </div>
      ) : null}

      {step === 2 ? (
        <div style={{ display: 'grid', gap: 12 }}>
          <div className="jk-preset-cards">
            <button
              type="button"
              className={cx('jk-preset-pick', workMode === 'acp' && 'selected')}
              onClick={() => handleSelectWorkMode('acp')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <strong>{t('onboardingWorkModeAcpTitle')}</strong>
                <span className="jk-badge">ACP</span>
              </div>
              <span className="jk-note">{t('onboardingWorkModeAcpDesc')}</span>
            </button>
            <button
              type="button"
              className={cx('jk-preset-pick', workMode === 'direct-llm' && 'selected')}
              onClick={() => handleSelectWorkMode('direct-llm')}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <strong>{t('onboardingWorkModeLlmTitle')}</strong>
                <span className="jk-badge">Direct-LLM</span>
              </div>
              <span className="jk-note">{t('onboardingWorkModeLlmDesc')}</span>
            </button>
          </div>
          <div className="jk-actions">
            <Btn onClick={() => setStep(1)}>← {t('onboardingPrev')}</Btn>
            <Btn kind="primary" onClick={() => setStep(3)}>
              {t('onboardingNext')} →
            </Btn>
          </div>
        </div>
      ) : null}

      {step === 3 ? (
        <div style={{ display: 'grid', gap: 12 }}>
          {workMode === 'direct-llm' ? (
            <div className="jk-callout">{t('onboardingWorkspaceLlmNote')}</div>
          ) : null}
          <Field label={t('onboardingWorkspaceLabel')} hint={t('onboardingWorkspaceHint')} wide>
            <div className="jk-actions">
              <input
                className="jk-input"
                type="text"
                style={{ flex: 1 }}
                value={workspaceRoot}
                placeholder={t('onboardingWorkspaceDefault')}
                onChange={(e) => setWorkspaceRoot(e.target.value)}
              />
              {isElectronBridge() ? (
                <Btn onClick={() => void handlePickWorkspace()}>{t('workspacePickBtn')}</Btn>
              ) : null}
              {workspaceRoot ? (
                <Btn onClick={() => setWorkspaceRoot('')}>{t('workspaceClearBtn')}</Btn>
              ) : null}
            </div>
          </Field>
          <div className="jk-actions">
            <Btn onClick={() => setStep(2)}>← {t('onboardingPrev')}</Btn>
            <Btn kind="primary" onClick={() => setStep(4)}>
              {t('onboardingNext')} →
            </Btn>
          </div>
        </div>
      ) : null}

      {step === 4 ? (
        <div style={{ display: 'grid', gap: 12 }}>
          <div className="jk-preset-cards">
            {modePresets.map((p) => {
              const active = (selectedPreset?.id ?? presetId) === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  className={cx('jk-preset-pick', active && 'selected')}
                  onClick={() => setPresetId(p.id)}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <strong>{p.name}</strong>
                    <span className="jk-badge">{p.type}</span>
                  </div>
                  <span className="jk-mono">
                    {p.type === 'acp'
                      ? `${p.command} ${p.args.join(' ')}`
                      : `${p.baseUrl} · ${p.model}`}
                  </span>
                  {p.description ? <span className="jk-note">{p.description}</span> : null}
                </button>
              );
            })}
          </div>
          {selectedPreset?.type === 'direct-llm' ? (
            <Field label={t('llmApiKey')} hint={t('llmApiKeyHint')}>
              <input
                className="jk-input"
                type="password"
                value={llmApiKey}
                onChange={(e) => setLlmApiKey(e.target.value)}
              />
            </Field>
          ) : null}
          <div className="jk-actions">
            <Btn onClick={() => setStep(3)}>← {t('onboardingPrev')}</Btn>
            <Btn kind="primary" onClick={() => setStep(5)}>
              {t('onboardingNext')} →
            </Btn>
          </div>
        </div>
      ) : null}

      {step === 5 ? (
        <div style={{ display: 'grid', gap: 10 }}>
          <div className="jk-callout">
            <div style={{ display: 'grid', gap: 4 }}>
              <div>
                <strong>{label}</strong> · <span className="jk-mono">{apiBase}</span>
              </div>
              <div>
                {t('onboardingWorkModeLabel')}:{' '}
                <code>
                  {workMode === 'acp'
                    ? t('onboardingWorkModeAcpTitle')
                    : t('onboardingWorkModeLlmTitle')}
                </code>
              </div>
              <div>
                {t('onboardingWorkspaceSummaryLabel')}:{' '}
                <code>{workspaceRoot.trim() || t('onboardingWorkspaceDefault')}</code>
              </div>
              <div>
                {t('accountPreset')}: <code>{selectedPreset?.name ?? presetId}</code> (
                {selectedPreset?.id ?? presetId})
              </div>
              <div>
                {t('accountKey')}: <code>••••••••</code> ({t('accountHasKey')})
              </div>
            </div>
          </div>
          <div className="jk-actions">
            <Btn disabled={busy} onClick={() => setStep(4)}>
              ← {t('onboardingPrev')}
            </Btn>
            <Btn kind="primary" disabled={busy} onClick={() => void handleFinish()}>
              {busy ? t('busy') : t('onboardingFinish')}
            </Btn>
          </div>
        </div>
      ) : null}

      {error ? <p className="jk-error">{error}</p> : null}
    </Card>
  );
}
