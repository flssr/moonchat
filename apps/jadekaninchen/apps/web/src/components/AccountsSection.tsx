import { useEffect, useState } from 'react';
import { apiRequest } from '../api.js';
import type { AccountItem, PersonaItem, PresetItem } from '../types.js';
import { Btn, Card, cx, Field, StateBadge, stateClass, type Translator } from './ui.js';

export function AccountsSection({
  t,
  accounts,
  selectedId,
  presets,
  personas,
  defaultApiBase,
  onSelect,
  onChanged,
  onOpenOnboarding,
}: {
  t: Translator;
  accounts: AccountItem[];
  selectedId: string;
  presets: PresetItem[];
  personas: PersonaItem[];
  defaultApiBase: string;
  onSelect: (id: string) => void;
  onChanged: (nextSelectedId?: string) => Promise<void>;
  onOpenOnboarding: () => void;
}) {
  const current = accounts.find((a) => a.id === selectedId) ?? null;

  const [addOpen, setAddOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const [newForm, setNewForm] = useState({
    label: '',
    accountKey: '',
    presetId: presets[0]?.id ?? 'opencode-acp',
    apiBase: defaultApiBase || 'https://api.mondchat.com',
    llmApiKey: '',
  });

  const [editForm, setEditForm] = useState({
    label: '',
    presetId: '',
    persona: 'default',
    apiBase: '',
    accountKey: '',
    llmApiKey: '',
  });

  useEffect(() => {
    if (!newForm.presetId && presets[0]?.id) {
      setNewForm((f) => ({ ...f, presetId: presets[0].id }));
    }
  }, [presets, newForm.presetId]);

  useEffect(() => {
    if (!current) return;
    setEditForm({
      label: current.label,
      presetId: current.presetId,
      persona: current.persona || 'default',
      apiBase: current.apiBase,
      accountKey: '',
      llmApiKey: '',
    });
  }, [current?.id, current?.updatedAt]);

  const handleAdd = async () => {
    if (!newForm.label.trim() || !newForm.accountKey.trim()) {
      setError(t('accountKeyHint'));
      return;
    }
    setBusy('add');
    setNotice('');
    setError('');
    try {
      const res = await apiRequest<{
        account: { id: string };
        startError?: { title?: string; suggestion?: string } | null;
      }>('/api/accounts', {
        method: 'POST',
        body: {
          label: newForm.label.trim(),
          accountKey: newForm.accountKey.trim(),
          presetId: newForm.presetId || presets[0]?.id || 'opencode-acp',
          apiBase: newForm.apiBase.trim() || undefined,
          llmApiKey: newForm.llmApiKey.trim() || undefined,
          autoStart: true,
        },
      });
      setAddOpen(false);
      setNewForm({
        label: '',
        accountKey: '',
        presetId: presets[0]?.id ?? 'opencode-acp',
        apiBase: defaultApiBase || 'https://api.mondchat.com',
        llmApiKey: '',
      });
      setNotice(t('accountAdded'));
      if (res.startError?.title) {
        setError(`${res.startError.title}：${res.startError.suggestion ?? ''}`);
      }
      await onChanged(res.account.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  const handleSaveCurrent = async () => {
    if (!current) return;
    setBusy('save');
    setNotice('');
    setError('');
    try {
      await apiRequest(`/api/accounts/${encodeURIComponent(current.id)}`, {
        method: 'PUT',
        body: {
          label: editForm.label.trim(),
          presetId: editForm.presetId,
          persona: editForm.persona,
          apiBase: editForm.apiBase.trim(),
          ...(editForm.accountKey.trim() ? { accountKey: editForm.accountKey.trim() } : {}),
          ...(editForm.llmApiKey.trim() ? { llmApiKey: editForm.llmApiKey.trim() } : {}),
        },
      });
      setEditForm((f) => ({ ...f, accountKey: '', llmApiKey: '' }));
      setNotice(t('accountSaved'));
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  const handleRemove = async (acc: AccountItem) => {
    if (!window.confirm(t('accountRemoveConfirm', { label: acc.label }))) return;
    setBusy(`del:${acc.id}`);
    setNotice('');
    setError('');
    try {
      await apiRequest(`/api/accounts/${encodeURIComponent(acc.id)}`, { method: 'DELETE' });
      setNotice(t('accountRemoved'));
      const remaining = accounts.filter((a) => a.id !== acc.id);
      await onChanged(remaining[0]?.id ?? '');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  const handleAll = async (action: 'start' | 'stop') => {
    setBusy(action);
    setNotice('');
    setError('');
    const failures: string[] = [];
    try {
      for (const acc of accounts) {
        try {
          await apiRequest(`/api/accounts/${encodeURIComponent(acc.id)}/${action}`, {
            method: 'POST',
          });
        } catch (err) {
          failures.push(`${acc.label}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      if (failures.length > 0) {
        setError(failures.join('；'));
      }
      await onChanged();
    } finally {
      setBusy('');
    }
  };

  return (
    <Card
      id="accounts-section"
      title={t('accountsTitle')}
      desc={t('accountsDesc')}
      className="jk-span2"
      right={
        <div className="jk-actions">
          <Btn small onClick={onOpenOnboarding}>
            {t('onboardingOpen')}
          </Btn>
          {accounts.length > 0 ? (
            <>
              <Btn small disabled={busy !== ''} onClick={() => void handleAll('start')}>
                {busy === 'start' ? t('busy') : t('accountStartAll')}
              </Btn>
              <Btn small disabled={busy !== ''} onClick={() => void handleAll('stop')}>
                {busy === 'stop' ? t('busy') : t('accountStopAll')}
              </Btn>
            </>
          ) : null}
          <Btn
            kind="primary"
            small
            onClick={() => {
              setAddOpen((v) => !v);
              setError('');
            }}
          >
            {addOpen ? t('cancel') : t('accountAdd')}
          </Btn>
        </div>
      }
    >
      {accounts.length === 0 ? (
        <div className="jk-empty">{t('accountEmpty')}</div>
      ) : (
        <div className="jk-account-list">
          {accounts.map((acc) => {
            const isCurrent = acc.id === selectedId;
            const st = acc.runtime.syncState;
            return (
              <div key={acc.id} className={cx('jk-account', isCurrent && 'current')}>
                <span className={cx('jk-dot', stateClass(st))} />
                <div className="jk-account-main">
                  <span className="jk-account-name" title={acc.label}>
                    {acc.label}
                  </span>
                  {isCurrent ? <span className="jk-badge ok">{t('accountCurrent')}</span> : null}
                  <StateBadge state={st} />
                  <span className="jk-badge">{acc.presetId}</span>
                  <span className="jk-note">🐰 {acc.persona || 'default'}</span>
                  <span className={cx('jk-badge', acc.hasAccountKey ? '' : 'err')}>
                    {acc.hasAccountKey ? t('accountHasKey') : t('accountNoKey')}
                  </span>
                </div>
                <div className="jk-actions">
                  {!isCurrent ? (
                    <Btn small onClick={() => onSelect(acc.id)}>
                      {t('accountSwitch')}
                    </Btn>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {addOpen ? (
        <div className="jk-divider jk-form">
          <Field label={t('accountName')}>
            <input
              className="jk-input"
              type="text"
              value={newForm.label}
              placeholder={t('accountNamePlaceholder')}
              onChange={(e) => setNewForm({ ...newForm, label: e.target.value })}
            />
          </Field>
          <Field label={t('accountKey')} hint={t('accountKeyHint')}>
            <input
              className="jk-input"
              type="password"
              value={newForm.accountKey}
              onChange={(e) => setNewForm({ ...newForm, accountKey: e.target.value })}
            />
          </Field>
          <Field label={t('accountPreset')}>
            <select
              className="jk-select"
              value={newForm.presetId}
              onChange={(e) => setNewForm({ ...newForm, presetId: e.target.value })}
            >
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.type})
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('accountApiBase')}>
            <input
              className="jk-input"
              type="text"
              value={newForm.apiBase}
              onChange={(e) => setNewForm({ ...newForm, apiBase: e.target.value })}
            />
          </Field>
          <Field label={t('llmApiKey')} hint={t('llmApiKeyHint')} wide>
            <input
              className="jk-input"
              type="password"
              value={newForm.llmApiKey}
              onChange={(e) => setNewForm({ ...newForm, llmApiKey: e.target.value })}
            />
          </Field>
          <div className="jk-field wide jk-actions">
            <Btn kind="primary" disabled={busy !== ''} onClick={() => void handleAdd()}>
              {busy === 'add' ? t('busy') : t('accountAddStart')}
            </Btn>
            <Btn disabled={busy !== ''} onClick={() => setAddOpen(false)}>
              {t('cancel')}
            </Btn>
          </div>
        </div>
      ) : null}

      {current ? (
        <div className="jk-divider jk-form">
          <Field label={t('accountName')}>
            <input
              className="jk-input"
              type="text"
              value={editForm.label}
              onChange={(e) => setEditForm({ ...editForm, label: e.target.value })}
            />
          </Field>
          <Field label={t('accountPreset')}>
            <select
              className="jk-select"
              value={editForm.presetId}
              onChange={(e) => setEditForm({ ...editForm, presetId: e.target.value })}
            >
              {presets.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.type})
                </option>
              ))}
              {!presets.some((p) => p.id === editForm.presetId) && editForm.presetId ? (
                <option value={editForm.presetId}>{editForm.presetId}</option>
              ) : null}
            </select>
          </Field>
          <Field label={t('accountPersona')}>
            <select
              className="jk-select"
              value={editForm.persona}
              onChange={(e) => setEditForm({ ...editForm, persona: e.target.value })}
            >
              {personas.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name || p.id}
                </option>
              ))}
              {!personas.some((p) => p.id === editForm.persona) ? (
                <option value={editForm.persona}>{editForm.persona}</option>
              ) : null}
            </select>
          </Field>
          <Field label={t('accountApiBase')}>
            <input
              className="jk-input"
              type="text"
              value={editForm.apiBase}
              onChange={(e) => setEditForm({ ...editForm, apiBase: e.target.value })}
            />
          </Field>
          <Field
            label={t('accountKey')}
            hint={`${current.hasAccountKey ? t('accountHasKey') : t('accountNoKey')} · ${t('accountKeyEditHint')}`}
          >
            <input
              className="jk-input"
              type="password"
              value={editForm.accountKey}
              onChange={(e) => setEditForm({ ...editForm, accountKey: e.target.value })}
            />
          </Field>
          <Field
            label={t('llmApiKey')}
            hint={`${current.hasLlmApiKey ? t('accountHasKey') : t('none')} · ${t('llmApiKeyHint')}`}
          >
            <input
              className="jk-input"
              type="password"
              value={editForm.llmApiKey}
              onChange={(e) => setEditForm({ ...editForm, llmApiKey: e.target.value })}
            />
          </Field>
          <div className="jk-field wide jk-actions">
            <Btn kind="primary" disabled={busy !== ''} onClick={() => void handleSaveCurrent()}>
              {busy === 'save' ? t('busy') : t('accountSave')}
            </Btn>
            <Btn kind="danger" disabled={busy !== ''} onClick={() => void handleRemove(current)}>
              {busy === `del:${current.id}` ? t('busy') : t('accountRemove')}
            </Btn>
          </div>
        </div>
      ) : null}

      {notice ? <p className="jk-notice">{notice}</p> : null}
      {error ? <p className="jk-error">{error}</p> : null}
    </Card>
  );
}
