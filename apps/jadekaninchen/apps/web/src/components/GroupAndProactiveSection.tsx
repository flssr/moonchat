import { useEffect, useState } from 'react';
import { apiRequest } from '../api.js';
import type { AccountItem, ProactiveConfig, ProactiveResponse } from '../types.js';
import {
  Btn,
  Card,
  Field,
  formatGroupNumberList,
  parseGroupNumbers,
  Switch,
  type Translator,
} from './ui.js';

export function GroupPolicyCard({
  t,
  account,
  onSaved,
}: {
  t: Translator;
  account: AccountItem;
  onSaved: () => Promise<void>;
}) {
  const [requireMention, setRequireMention] = useState(
    account.groupPolicy?.requireMentionOrReply !== false,
  );
  const [whitelistText, setWhitelistText] = useState(
    (account.groupPolicy?.allowedRoomIds ?? []).join(', '),
  );
  const [ignoreSendersText, setIgnoreSendersText] = useState(
    (account.groupPolicy?.ignoreSenderIds ?? []).join(', '),
  );
  const [maxReplies, setMaxReplies] = useState(
    account.groupPolicy?.maxConsecutiveAutoReplies ?? 3,
  );
  const [cooldownMin, setCooldownMin] = useState(
    Math.round((account.groupPolicy?.cooldownMs ?? 300_000) / 60_000),
  );
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    setRequireMention(account.groupPolicy?.requireMentionOrReply !== false);
    setWhitelistText((account.groupPolicy?.allowedRoomIds ?? []).join(', '));
    setIgnoreSendersText((account.groupPolicy?.ignoreSenderIds ?? []).join(', '));
    setMaxReplies(account.groupPolicy?.maxConsecutiveAutoReplies ?? 3);
    setCooldownMin(Math.round((account.groupPolicy?.cooldownMs ?? 300_000) / 60_000));
    setNotice('');
    setError('');
  }, [account.id, account.updatedAt]);

  const parsedRooms = parseGroupNumbers(whitelistText);
  const preview =
    parsedRooms.length === 0
      ? t('chatWhitelistAll')
      : t('chatWhitelistList', {
          count: parsedRooms.length,
          list: formatGroupNumberList(parsedRooms),
        });

  const handleSave = async () => {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const ignoreSenderIds = ignoreSendersText
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      await apiRequest(`/api/accounts/${encodeURIComponent(account.id)}`, {
        method: 'PUT',
        body: {
          groupPolicy: {
            requireMentionOrReply: requireMention,
            allowedRoomIds: parsedRooms,
            ignoreSenderIds,
            maxConsecutiveAutoReplies: Math.max(1, Math.round(maxReplies || 3)),
            cooldownMs: Math.max(1, Math.round(cooldownMin || 5)) * 60_000,
          },
        },
      });
      setNotice(t('chatSaved'));
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title={t('chatTitle')}
      desc={t('chatDesc')}
      right={
        <span className="jk-badge">
          {parsedRooms.length > 0 ? `${parsedRooms.length} 个白名单群` : '不限群'}
        </span>
      }
    >
      <div className="jk-form">
        <Field label={t('chatRequireMention')} hint={t('chatRequireMentionHint')} wide>
          <div className="jk-switch-row">
            <Switch
              on={requireMention}
              label={t('chatRequireMention')}
              onChange={setRequireMention}
            />
            <span className="jk-note">{requireMention ? t('on') : t('off')}</span>
          </div>
        </Field>
        <Field label={t('groupWhitelist')} hint={t('groupWhitelistHint')} wide>
          <input
            className="jk-input"
            type="text"
            value={whitelistText}
            placeholder="G1, G3"
            onChange={(e) => setWhitelistText(e.target.value)}
          />
        </Field>
        <Field label={t('chatIgnoreSenders')} hint={t('chatIgnoreSendersHint')} wide>
          <input
            className="jk-input"
            type="text"
            value={ignoreSendersText}
            placeholder="100000010, 100000011"
            onChange={(e) => setIgnoreSendersText(e.target.value)}
          />
        </Field>
        <Field label={t('chatMaxReplies')}>
          <input
            className="jk-input"
            type="number"
            min={1}
            value={maxReplies}
            onChange={(e) => setMaxReplies(Number(e.target.value))}
          />
        </Field>
        <Field label={t('chatCooldownMin')}>
          <input
            className="jk-input"
            type="number"
            min={1}
            value={cooldownMin}
            onChange={(e) => setCooldownMin(Number(e.target.value))}
          />
        </Field>
      </div>

      <div className="jk-callout">
        <span className="jk-dot ok" style={{ marginTop: 5 }} />
        <span>{preview}</span>
      </div>

      <div className="jk-actions">
        <Btn kind="primary" disabled={busy} onClick={() => void handleSave()}>
          {busy ? t('busy') : t('chatSave')}
        </Btn>
        {notice ? <span className="jk-notice">{notice}</span> : null}
      </div>
      {error ? <p className="jk-error">{error}</p> : null}
    </Card>
  );
}

const DEFAULT_PROACTIVE: ProactiveConfig = {
  enabled: true,
  quietHours: '23:00-08:00',
  idleMinutes: 120,
  allowGroupSilence: false,
  allowGroupProactive: false,
  maxPerHourPerConv: 1,
  maxPerDayPerConv: 3,
  accountMaxPerHour: 6,
  maxUnansweredStreak: 2,
  maxSilentStreak: 3,
  utcOffsetHours: 8,
};

export function ProactiveCard({
  t,
  accountId,
  proactiveData,
  onSaved,
}: {
  t: Translator;
  accountId: string;
  proactiveData: ProactiveResponse | null;
  onSaved: () => Promise<void>;
}) {
  const [cfg, setCfg] = useState<ProactiveConfig>(proactiveData?.config ?? DEFAULT_PROACTIVE);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (proactiveData?.config) {
      setCfg(proactiveData.config);
    }
    setNotice('');
    setError('');
  }, [accountId, proactiveData?.config?.quietHours, proactiveData?.config?.idleMinutes, proactiveData?.config?.enabled]);

  const convEntries = Object.values(proactiveData?.proactive?.conversations ?? {});
  const pendingReminders = convEntries.reduce(
    (sum, c) => sum + (c.reminders ?? []).filter((r) => !r.firedAt).length,
    0,
  );

  const handleSave = async () => {
    setBusy(true);
    setNotice('');
    setError('');
    try {
      await apiRequest(`/api/accounts/${encodeURIComponent(accountId)}/proactive`, {
        method: 'PUT',
        body: {
          enabled: cfg.enabled,
          quietHours: cfg.quietHours,
          idleMinutes: Number(cfg.idleMinutes),
          maxPerHourPerConv: Number(cfg.maxPerHourPerConv),
          maxPerDayPerConv: Number(cfg.maxPerDayPerConv),
          accountMaxPerHour: Number(cfg.accountMaxPerHour),
          allowGroupSilence: cfg.allowGroupSilence,
          allowGroupProactive: cfg.allowGroupProactive,
        },
      });
      setNotice(t('proactiveSaved'));
      await onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card
      title={t('proactiveTitle')}
      desc={t('proactiveDesc')}
      right={
        <span className={`jk-badge ${cfg.enabled ? 'ok' : ''}`}>
          {cfg.enabled ? t('on') : t('off')}
        </span>
      }
    >
      <div className="jk-form">
        <Field label={t('proactiveEnabled')}>
          <div className="jk-switch-row">
            <Switch
              on={cfg.enabled}
              label={t('proactiveEnabled')}
              onChange={(enabled) => setCfg({ ...cfg, enabled })}
            />
            <span className="jk-note">{cfg.enabled ? t('on') : t('off')}</span>
          </div>
        </Field>
        <Field label={t('quiet')} hint={t('quietHint')}>
          <input
            className="jk-input"
            type="text"
            value={cfg.quietHours}
            placeholder="23:00-08:00"
            onChange={(e) => setCfg({ ...cfg, quietHours: e.target.value })}
          />
        </Field>
        <Field label={t('idle')}>
          <input
            className="jk-input"
            type="number"
            min={1}
            value={cfg.idleMinutes}
            onChange={(e) => setCfg({ ...cfg, idleMinutes: Number(e.target.value) })}
          />
        </Field>
        <Field label={t('perHourConv')}>
          <input
            className="jk-input"
            type="number"
            min={1}
            value={cfg.maxPerHourPerConv}
            onChange={(e) => setCfg({ ...cfg, maxPerHourPerConv: Number(e.target.value) })}
          />
        </Field>
        <Field label={t('perDayConv')}>
          <input
            className="jk-input"
            type="number"
            min={1}
            value={cfg.maxPerDayPerConv}
            onChange={(e) => setCfg({ ...cfg, maxPerDayPerConv: Number(e.target.value) })}
          />
        </Field>
        <Field label={t('perHourAcc')}>
          <input
            className="jk-input"
            type="number"
            min={1}
            value={cfg.accountMaxPerHour}
            onChange={(e) => setCfg({ ...cfg, accountMaxPerHour: Number(e.target.value) })}
          />
        </Field>
        <Field label={t('allowGroupSilence')}>
          <div className="jk-switch-row">
            <Switch
              on={cfg.allowGroupSilence}
              label={t('allowGroupSilence')}
              onChange={(allowGroupSilence) => setCfg({ ...cfg, allowGroupSilence })}
            />
            <span className="jk-note">{cfg.allowGroupSilence ? t('on') : t('off')}</span>
          </div>
        </Field>
        <Field label={t('allowGroupProactive')}>
          <div className="jk-switch-row">
            <Switch
              on={cfg.allowGroupProactive}
              label={t('allowGroupProactive')}
              onChange={(allowGroupProactive) => setCfg({ ...cfg, allowGroupProactive })}
            />
            <span className="jk-note">{cfg.allowGroupProactive ? t('on') : t('off')}</span>
          </div>
        </Field>
      </div>

      <div className="jk-callout">
        <div style={{ display: 'grid', gap: 2 }}>
          <span>
            {t('proactiveSummary', {
              idle: cfg.idleMinutes,
              max: cfg.maxPerHourPerConv,
              quiet: cfg.quietHours || '—',
            })}
          </span>
          <span className="jk-note">
            {t('proactiveTracked', { count: convEntries.length, reminders: pendingReminders })}
          </span>
        </div>
      </div>

      <div className="jk-actions">
        <Btn kind="primary" disabled={busy} onClick={() => void handleSave()}>
          {busy ? t('busy') : t('proactiveSave')}
        </Btn>
        {notice ? <span className="jk-notice">{notice}</span> : null}
      </div>
      {error ? <p className="jk-error">{error}</p> : null}
    </Card>
  );
}
