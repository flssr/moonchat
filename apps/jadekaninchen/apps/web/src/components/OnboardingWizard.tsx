import { useState } from 'react';
import { apiRequest } from '../api.js';
import type { PresetItem } from '../types.js';
import { Btn, Card, cx, Field, type Translator } from './ui.js';

export function OnboardingWizard({
  t,
  presets,
  defaultApiBase,
  onCreated,
  onDismiss,
  canDismiss,
}: {
  t: Translator;
  presets: PresetItem[];
  defaultApiBase: string;
  onCreated: (accountId: string, startError?: string | null) => Promise<void>;
  onDismiss?: () => void;
  canDismiss: boolean;
}) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [label, setLabel] = useState('');
  const [accountKey, setAccountKey] = useState('');
  const [apiBase, setApiBase] = useState(defaultApiBase || 'https://api.mondchat.com');
  const [presetId, setPresetId] = useState(presets[0]?.id ?? 'opencode-acp');
  const [llmApiKey, setLlmApiKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const selectedPreset = presets.find((p) => p.id === presetId) ?? presets[0];

  const handleFinish = async () => {
    if (!label.trim() || !accountKey.trim()) {
      setError(t('accountKeyHint'));
      setStep(1);
      return;
    }
    setBusy(true);
    setError('');
    try {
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
            {presets.map((p) => {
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
                    {p.type === 'acp' ? `${p.command} ${p.args.join(' ')}` : `${p.baseUrl} · ${p.model}`}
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
            <Btn onClick={() => setStep(1)}>← {t('onboardingPrev')}</Btn>
            <Btn kind="primary" onClick={() => setStep(3)}>
              {t('onboardingNext')} →
            </Btn>
          </div>
        </div>
      ) : null}

      {step === 3 ? (
        <div style={{ display: 'grid', gap: 10 }}>
          <div className="jk-callout">
            <div style={{ display: 'grid', gap: 4 }}>
              <div>
                <strong>{label}</strong> · <span className="jk-mono">{apiBase}</span>
              </div>
              <div>
                {t('accountPreset')}: <code>{selectedPreset?.name ?? presetId}</code> ({selectedPreset?.id ?? presetId})
              </div>
              <div>
                {t('accountKey')}: <code>••••••••</code> ({t('accountHasKey')})
              </div>
            </div>
          </div>
          <div className="jk-actions">
            <Btn disabled={busy} onClick={() => setStep(2)}>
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
