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
  onSelect,
  onChanged,
  onOpenOnboarding,
}: {
  t: Translator;
  accounts: AccountItem[];
  selectedId: string;
  presets: PresetItem[];
  personas: PersonaItem[];
  onSelect: (id: string) => void;
  onChanged: (nextSelectedId?: string) => Promise<void>;
  onOpenOnboarding: () => void;
}) {
  const current = accounts.find((a) => a.id === selectedId) ?? null;

  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const [editForm, setEditForm] = useState({
    label: '',
    presetId: '',
    persona: 'default',
    apiBase: '',
    accountKey: '',
    llmApiKey: '',
  });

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

  return (
    <Card
      id="accounts-section"
      title={t('accountsTitle')}
      desc={t('accountsDesc')}
      className="jk-span2"
      right={
        <div className="jk-actions">
          <Btn kind="primary" small onClick={onOpenOnboarding}>
            {t('accountAdd')}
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
