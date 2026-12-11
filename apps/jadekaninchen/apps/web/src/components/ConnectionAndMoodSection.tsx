import { useEffect, useState } from 'react';
import { apiRequest } from '../api.js';
import type { AccountItem, MoodResponse } from '../types.js';
import {
  Btn,
  Card,
  Field,
  formatClock,
  formatTime,
  moodIcon,
  moodLabelKey,
  StateBadge,
  StateMachineBar,
  type Translator,
} from './ui.js';

export function ConnectionCard({
  t,
  account,
  onChanged,
}: {
  t: Translator;
  account: AccountItem;
  onChanged: () => Promise<void>;
}) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const rt = account.runtime;
  const st = rt.syncState;
  const stats = rt.stats;

  const runAction = async (action: 'start' | 'stop' | 'restart') => {
    setBusy(action);
    setError('');
    try {
      if (action === 'restart') {
        await apiRequest(`/api/accounts/${encodeURIComponent(account.id)}/stop`, { method: 'POST' });
        await apiRequest(`/api/accounts/${encodeURIComponent(account.id)}/start`, { method: 'POST' });
      } else {
        await apiRequest(`/api/accounts/${encodeURIComponent(account.id)}/${action}`, {
          method: 'POST',
        });
      }
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  return (
    <Card title={t('bridgeTitle')} desc={t('bridgeDesc')} right={<StateBadge state={st} />}>
      <StateMachineBar state={st} />

      <div className="jk-kv">
        <span>{t('apiAddress')}</span>
        <code className="jk-mono">{account.apiBase}</code>
      </div>
      <div className="jk-kv">
        <span>{t('platformId')}</span>
        <code className="jk-mono">
          {rt.platformAccountId || '—'}
          {rt.displayName ? ` (${rt.displayName})` : ''}
        </code>
      </div>
      <div className="jk-kv">
        <span>{t('startedAt')}</span>
        <span className="jk-mono">{formatTime(rt.startedAt)}</span>
      </div>
      <div className="jk-kv">
        <span>{t('turnStats')}</span>
        <span className="jk-mono">
          {stats
            ? `收 ${stats.inboundReceived} · 执 ${stats.turnsExecuted} · 发 ${stats.outboundSent} · 静默 ${stats.turnsSilent} · 失败 ${stats.turnsFailed}`
            : '—'}
        </span>
      </div>

      {rt.humanError ? (
        <div className="jk-error-box">
          <strong>
            [{rt.humanError.category}] {rt.humanError.title}
          </strong>
          <div>{rt.humanError.suggestion}</div>
          <div className="raw">{rt.humanError.raw}</div>
          {rt.lastErrorAt ? <span className="jk-note">{formatTime(rt.lastErrorAt)}</span> : null}
        </div>
      ) : rt.lastError ? (
        <div className="jk-error-box">
          <strong>{t('lastError')}</strong>
          <div className="raw">{rt.lastError}</div>
        </div>
      ) : null}

      <div className="jk-actions">
        <Btn
          kind="primary"
          disabled={busy !== '' || rt.running}
          onClick={() => void runAction('start')}
        >
          {busy === 'start' ? t('busy') : t('start')}
        </Btn>
        <Btn disabled={busy !== '' || !rt.running} onClick={() => void runAction('stop')}>
          {busy === 'stop' ? t('busy') : t('stop')}
        </Btn>
        <Btn disabled={busy !== '' || !rt.running} onClick={() => void runAction('restart')}>
          {busy === 'restart' ? t('busy') : t('restart')}
        </Btn>
      </div>

      {error ? <p className="jk-error">{error}</p> : null}
    </Card>
  );
}

export function MoodCard({
  t,
  accountId,
  moodData,
  onUpdated,
}: {
  t: Translator;
  accountId: string;
  moodData: MoodResponse | null;
  onUpdated: () => Promise<void>;
}) {
  const mood = moodData?.mood ?? {
    value: 60,
    level: 'normal' as const,
    toneTag: null,
    reason: null,
    updatedAt: '',
  };
  const history = moodData?.history ?? [];

  const [valueInput, setValueInput] = useState(mood.value);
  const [reasonInput, setReasonInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setValueInput(mood.value);
  }, [accountId, mood.value]);

  const submitMood = async (nextVal: number, reason: string) => {
    const clamped = Math.max(5, Math.min(100, Math.round(nextVal)));
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await apiRequest(`/api/accounts/${encodeURIComponent(accountId)}/mood`, {
        method: 'POST',
        body: { value: clamped, reason: reason.trim() || 'manual adjustment' },
      });
      setReasonInput('');
      setNotice(t('moodSaved', { value: clamped }));
      await onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title={t('moodTitle')}
      desc={t('moodHint')}
      right={
        <span className="jk-badge">
          {moodIcon(mood.level)} {t('moodValue', { value: mood.value })}
        </span>
      }
    >
      <div className="jk-mood-head">
        <b>
          {moodIcon(mood.level)} {t(moodLabelKey(mood.level))}
        </b>
        {mood.toneTag ? <span className="jk-badge">{mood.toneTag}</span> : null}
        {mood.reason ? <span className="jk-note">{t('moodReason', { reason: mood.reason })}</span> : null}
      </div>

      <div className="jk-mood-bar">
        <i style={{ width: `${Math.max(4, Math.min(100, mood.value))}%` }} />
      </div>

      <div className="jk-actions">
        <Btn
          small
          disabled={busy}
          onClick={() => void submitMood(mood.value + 10, t('moodUp'))}
        >
          + {t('moodUp')}
        </Btn>
        <Btn
          small
          disabled={busy}
          onClick={() => void submitMood(mood.value - 10, t('moodDown'))}
        >
          − {t('moodDown')}
        </Btn>
        <Btn small disabled={busy} onClick={() => void submitMood(60, t('moodReset'))}>
          {t('moodReset')}
        </Btn>
      </div>

      <div className="jk-divider" style={{ display: 'grid', gap: 10 }}>
        <Field label={t('moodDirectLabel')}>
          <div className="jk-slider-row">
            <input
              type="range"
              min={5}
              max={100}
              value={valueInput}
              onChange={(e) => setValueInput(Number(e.target.value))}
            />
            <input
              className="jk-input"
              type="number"
              min={5}
              max={100}
              style={{ width: 72 }}
              value={valueInput}
              onChange={(e) => setValueInput(Number(e.target.value))}
            />
          </div>
        </Field>
        <Field label={t('moodReasonLabel')}>
          <input
            className="jk-input"
            type="text"
            value={reasonInput}
            placeholder={t('moodReasonPlaceholder')}
            onChange={(e) => setReasonInput(e.target.value)}
          />
        </Field>
        <div className="jk-actions">
          <Btn
            kind="primary"
            small
            disabled={busy}
            onClick={() => void submitMood(valueInput, reasonInput)}
          >
            {busy ? t('busy') : t('moodSave')}
          </Btn>
          {notice ? <span className="jk-notice">{notice}</span> : null}
        </div>
      </div>

      {history.length > 0 ? (
        <div className="jk-history jk-divider">
          <div className="jk-field-label">{t('moodHistory')}</div>
          {[...history]
            .reverse()
            .slice(0, 5)
            .map((entry, i) => (
              <div key={`${entry.at}-${i}`} className="jk-history-row">
                <time>{formatClock(entry.at)}</time>
                <span className={entry.delta >= 0 ? 'up' : 'down'}>
                  {entry.delta >= 0 ? `↑ +${entry.delta}` : `↓ ${entry.delta}`} → {entry.value}
                </span>
                <span className="why" title={entry.reason || entry.source}>
                  {entry.reason || entry.source}
                </span>
              </div>
            ))}
        </div>
      ) : null}

      {error ? <p className="jk-error">{error}</p> : null}
    </Card>
  );
}
