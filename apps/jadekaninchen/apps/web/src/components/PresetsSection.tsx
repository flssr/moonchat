import { useState } from 'react';
import { apiRequest } from '../api.js';
import type { PresetItem } from '../types.js';
import { Btn, Card, Field, Switch, type Translator } from './ui.js';

interface PresetDraft {
  id: string;
  name: string;
  type: 'acp' | 'direct-llm';
  description: string;
  // ACP fields
  command: string;
  args: string;
  cwd: string;
  passEnv: string;
  extraEnv: string;
  idleTimeoutMs: number;
  totalTimeoutMs: number;
  allowInBandFallback: boolean;
  // Direct-LLM fields
  baseUrl: string;
  model: string;
  apiKeyEnv: string;
  apiKey: string;
  timeoutMs: number;
}

const EMPTY_DRAFT: PresetDraft = {
  id: '',
  name: '',
  type: 'acp',
  description: '',
  command: '',
  args: '',
  cwd: '',
  passEnv: '',
  extraEnv: '',
  idleTimeoutMs: 45_000,
  totalTimeoutMs: 180_000,
  allowInBandFallback: false,
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  apiKeyEnv: 'JADEKANINCHEN_LLM_API_KEY',
  apiKey: '',
  timeoutMs: 45_000,
};

function presetToDraft(p: PresetItem): PresetDraft {
  if (p.type === 'acp') {
    const envLines = Object.entries(p.env ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');
    return {
      ...EMPTY_DRAFT,
      id: p.id,
      name: p.name,
      type: 'acp',
      description: p.description ?? '',
      command: p.command,
      args: (p.args ?? []).join(' '),
      cwd: p.cwd ?? '',
      passEnv: (p.passEnv ?? []).join(', '),
      extraEnv: envLines,
      idleTimeoutMs: p.idleTimeoutMs ?? 45_000,
      totalTimeoutMs: p.totalTimeoutMs ?? 180_000,
      allowInBandFallback: Boolean(p.allowInBandFallback),
    };
  }
  return {
    ...EMPTY_DRAFT,
    id: p.id,
    name: p.name,
    type: 'direct-llm',
    description: p.description ?? '',
    baseUrl: p.baseUrl,
    model: p.model,
    apiKeyEnv: p.apiKeyEnv ?? 'JADEKANINCHEN_LLM_API_KEY',
    apiKey: '',
    timeoutMs: p.timeoutMs ?? 45_000,
  };
}

function parseEnvLines(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

export function PresetsSection({
  t,
  presets,
  onChanged,
}: {
  t: Translator;
  presets: PresetItem[];
  onChanged: () => Promise<void>;
}) {
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState<PresetDraft>(EMPTY_DRAFT);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const openNew = () => {
    setEditingId(null);
    setDraft(EMPTY_DRAFT);
    setEditorOpen(true);
    setNotice('');
    setError('');
  };

  const openEdit = (p: PresetItem) => {
    setEditingId(p.id);
    setDraft(presetToDraft(p));
    setEditorOpen(true);
    setNotice('');
    setError('');
  };

  const handleSave = async () => {
    if (!draft.id.trim() || !draft.name.trim()) {
      setError('预设 ID 与显示名称不能为空');
      return;
    }
    if (draft.type === 'acp' && !draft.command.trim()) {
      setError('ACP 预设必须填写启动命令');
      return;
    }
    if (draft.type === 'direct-llm' && (!draft.baseUrl.trim() || !draft.model.trim())) {
      setError('Direct-LLM 预设必须填写 Base URL 与 Model');
      return;
    }

    setBusy('save');
    setNotice('');
    setError('');
    try {
      const payload =
        draft.type === 'acp'
          ? {
              id: draft.id.trim(),
              name: draft.name.trim(),
              type: 'acp',
              description: draft.description.trim() || undefined,
              command: draft.command.trim(),
              args: draft.args
                .trim()
                .split(/\s+/)
                .filter(Boolean),
              cwd: draft.cwd.trim() || undefined,
              passEnv: draft.passEnv
                .split(/[,，\s]+/)
                .map((s) => s.trim())
                .filter(Boolean),
              env: parseEnvLines(draft.extraEnv),
              idleTimeoutMs: Number(draft.idleTimeoutMs) || 45_000,
              totalTimeoutMs: Number(draft.totalTimeoutMs) || 180_000,
              allowInBandFallback: draft.allowInBandFallback,
            }
          : {
              id: draft.id.trim(),
              name: draft.name.trim(),
              type: 'direct-llm',
              description: draft.description.trim() || undefined,
              baseUrl: draft.baseUrl.trim(),
              model: draft.model.trim(),
              apiKeyEnv: draft.apiKeyEnv.trim() || 'JADEKANINCHEN_LLM_API_KEY',
              ...(draft.apiKey.trim() ? { apiKey: draft.apiKey.trim() } : {}),
              timeoutMs: Number(draft.timeoutMs) || 45_000,
            };

      await apiRequest('/api/presets', { method: 'POST', body: payload });
      setNotice(t('presetSaved'));
      setEditorOpen(false);
      setEditingId(null);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm(t('presetDeleteConfirm', { id }))) return;
    setBusy(`del:${id}`);
    setNotice('');
    setError('');
    try {
      await apiRequest(`/api/presets/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (editingId === id) {
        setEditorOpen(false);
        setEditingId(null);
      }
      setNotice(t('presetDeleted'));
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  return (
    <Card
      title={t('presetsTitle')}
      desc={t('presetsDesc')}
      className="jk-span2"
      right={
        <Btn kind="primary" small onClick={editorOpen ? () => setEditorOpen(false) : openNew}>
          {editorOpen ? t('cancel') : t('presetAdd')}
        </Btn>
      }
    >
      <div className="jk-callout warn">
        <span>🛡️</span>
        <span>{t('passEnvWarning')}</span>
      </div>

      <div className="jk-table-wrap">
        <table className="jk-table">
          <thead>
            <tr>
              <th>ID / 名称</th>
              <th>类型</th>
              <th>命令 / 端点</th>
              <th>工作目录 / passEnv</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {presets.map((p) => (
              <tr key={p.id}>
                <td className="jk-cell-wrap">
                  <strong>{p.id}</strong>
                  <div className="jk-note">{p.name}</div>
                  {p.description ? <div className="jk-note">{p.description}</div> : null}
                </td>
                <td>
                  <span className="jk-badge">{p.type}</span>
                </td>
                <td className="jk-cell-wrap">
                  <code className="jk-mono">
                    {p.type === 'acp'
                      ? `${p.command} ${(p.args ?? []).join(' ')}`
                      : `${p.baseUrl} · ${p.model}`}
                  </code>
                </td>
                <td className="jk-cell-wrap">
                  {p.type === 'acp' ? (
                    <div style={{ display: 'grid', gap: 3 }}>
                      <span className="jk-note">
                        cwd: <code className="jk-mono">{p.cwd || '(按会话沙箱隔离)'}</code>
                      </span>
                      <span className="jk-note">
                        passEnv:{' '}
                        <code className="jk-mono">
                          {(p.passEnv ?? []).length > 0 ? p.passEnv!.join(', ') : '(无透传)'}
                        </code>
                      </span>
                    </div>
                  ) : (
                    <span className="jk-note">
                      env: <code className="jk-mono">{p.apiKeyEnv || '—'}</code>
                      {p.hasApiKey ? ' · 已存密钥' : ''}
                    </span>
                  )}
                </td>
                <td>
                  <div className="jk-actions">
                    <Btn small onClick={() => openEdit(p)}>
                      {t('edit')}
                    </Btn>
                    <Btn
                      kind="danger"
                      small
                      disabled={busy !== ''}
                      onClick={() => void handleDelete(p.id)}
                    >
                      {busy === `del:${p.id}` ? t('busy') : t('delete')}
                    </Btn>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editorOpen ? (
        <div className="jk-divider jk-form">
          <Field label={t('presetId')}>
            <input
              className="jk-input"
              type="text"
              disabled={editingId !== null}
              value={draft.id}
              placeholder="my-acp"
              onChange={(e) => setDraft({ ...draft, id: e.target.value })}
            />
          </Field>
          <Field label={t('presetName')}>
            <input
              className="jk-input"
              type="text"
              value={draft.name}
              placeholder="OpenCode (ACP)"
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </Field>
          <Field label={t('presetType')}>
            <select
              className="jk-select"
              value={draft.type}
              onChange={(e) =>
                setDraft({ ...draft, type: e.target.value === 'direct-llm' ? 'direct-llm' : 'acp' })
              }
            >
              <option value="acp">acp</option>
              <option value="direct-llm">direct-llm</option>
            </select>
          </Field>
          <Field label={t('presetDesc')}>
            <input
              className="jk-input"
              type="text"
              value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            />
          </Field>

          {draft.type === 'acp' ? (
            <>
              <Field label={t('presetCommand')}>
                <input
                  className="jk-input"
                  type="text"
                  value={draft.command}
                  placeholder="opencode 或 gemini"
                  onChange={(e) => setDraft({ ...draft, command: e.target.value })}
                />
              </Field>
              <Field label={t('presetArgs')}>
                <input
                  className="jk-input"
                  type="text"
                  value={draft.args}
                  placeholder="acp 或 --experimental-acp"
                  onChange={(e) => setDraft({ ...draft, args: e.target.value })}
                />
              </Field>
              <Field label={t('presetCwd')} hint={t('presetCwdHint')} wide>
                <input
                  className="jk-input"
                  type="text"
                  value={draft.cwd}
                  placeholder="留空默认使用按会话隔离的沙箱目录"
                  onChange={(e) => setDraft({ ...draft, cwd: e.target.value })}
                />
              </Field>
              <Field label={t('presetPassEnv')} hint={t('presetPassEnvHint')} wide>
                <input
                  className="jk-input"
                  type="text"
                  value={draft.passEnv}
                  placeholder="OPENAI_API_KEY, GEMINI_API_KEY, DEEPSEEK_API_KEY"
                  onChange={(e) => setDraft({ ...draft, passEnv: e.target.value })}
                />
              </Field>
              <Field label={t('presetExtraEnv')} wide>
                <textarea
                  className="jk-textarea sm"
                  value={draft.extraEnv}
                  placeholder="OLLAMA_HOST=http://127.0.0.1:11434"
                  onChange={(e) => setDraft({ ...draft, extraEnv: e.target.value })}
                />
              </Field>
              <Field label={t('presetIdleTimeout')}>
                <input
                  className="jk-input"
                  type="number"
                  min={1000}
                  value={draft.idleTimeoutMs}
                  onChange={(e) => setDraft({ ...draft, idleTimeoutMs: Number(e.target.value) })}
                />
              </Field>
              <Field label={t('presetTotalTimeout')}>
                <input
                  className="jk-input"
                  type="number"
                  min={5000}
                  value={draft.totalTimeoutMs}
                  onChange={(e) => setDraft({ ...draft, totalTimeoutMs: Number(e.target.value) })}
                />
              </Field>
              <Field label={t('presetInBandFallback')} wide>
                <div className="jk-switch-row">
                  <Switch
                    on={draft.allowInBandFallback}
                    label={t('presetInBandFallback')}
                    onChange={(allowInBandFallback) =>
                      setDraft({ ...draft, allowInBandFallback })
                    }
                  />
                  <span className="jk-note">
                    {draft.allowInBandFallback ? t('on') : t('off')}
                  </span>
                </div>
              </Field>
            </>
          ) : (
            <>
              <Field label={t('presetBaseUrl')}>
                <input
                  className="jk-input"
                  type="text"
                  value={draft.baseUrl}
                  placeholder="https://api.deepseek.com/v1"
                  onChange={(e) => setDraft({ ...draft, baseUrl: e.target.value })}
                />
              </Field>
              <Field label={t('presetModel')}>
                <input
                  className="jk-input"
                  type="text"
                  value={draft.model}
                  placeholder="deepseek-chat"
                  onChange={(e) => setDraft({ ...draft, model: e.target.value })}
                />
              </Field>
              <Field label={t('presetApiKeyEnv')}>
                <input
                  className="jk-input"
                  type="text"
                  value={draft.apiKeyEnv}
                  onChange={(e) => setDraft({ ...draft, apiKeyEnv: e.target.value })}
                />
              </Field>
              <Field label={t('presetApiKey')} hint={t('presetApiKeyHint')}>
                <input
                  className="jk-input"
                  type="password"
                  value={draft.apiKey}
                  onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
                />
              </Field>
              <Field label={t('presetTimeout')}>
                <input
                  className="jk-input"
                  type="number"
                  min={1000}
                  value={draft.timeoutMs}
                  onChange={(e) => setDraft({ ...draft, timeoutMs: Number(e.target.value) })}
                />
              </Field>
            </>
          )}

          <div className="jk-field wide jk-actions">
            <Btn kind="primary" disabled={busy !== ''} onClick={() => void handleSave()}>
              {busy === 'save' ? t('busy') : t('presetSave')}
            </Btn>
            <Btn disabled={busy !== ''} onClick={() => setEditorOpen(false)}>
              {t('cancel')}
            </Btn>
          </div>
        </div>
      ) : null}

      {notice ? <p className="jk-notice">{notice}</p> : null}
      {error ? <p className="jk-error">{error}</p> : null}
    </Card>
  );
}
