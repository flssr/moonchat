import { useEffect, useState } from 'react';
import { apiRequest } from '../api.js';
import type { MemoryFilesResponse, MemorySnippet } from '../types.js';
import { Btn, Card, Field, type Translator } from './ui.js';



export function MemoryEditorCard({
  t,
  accountId,
  conversations,
  requestedConvKey,
  onClearRequested,
}: {
  t: Translator;
  accountId: string;
  conversations: string[];
  requestedConvKey: string;
  onClearRequested: () => void;
}) {
  const [convKey, setConvKey] = useState('');
  const [customKey, setCustomKey] = useState('');
  const [memoryMd, setMemoryMd] = useState('');
  const [summaryMd, setSummaryMd] = useState('');
  const [archiveMd, setArchiveMd] = useState('');
  const [topics, setTopics] = useState<Record<string, string>>({});
  const [rawCount, setRawCount] = useState(0);
  const [recallQuery, setRecallQuery] = useState('');
  const [recallResults, setRecallResults] = useState<MemorySnippet[] | null>(null);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const loadFiles = async (key: string) => {
    const clean = key.trim();
    if (!clean) return;
    setBusy('load');
    setNotice('');
    setError('');
    setRecallResults(null);
    try {
      const files = await apiRequest<MemoryFilesResponse>(
        `/api/accounts/${encodeURIComponent(accountId)}/memory/${encodeURIComponent(clean)}`,
      );
      setConvKey(clean);
      setMemoryMd(files.memoryMd ?? '');
      setSummaryMd(files.summaryMd ?? '');
      setArchiveMd(files.archiveMd ?? '');
      setTopics(files.topics ?? {});
      setRawCount(files.rawCount ?? 0);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  useEffect(() => {
    setConvKey('');
    setMemoryMd('');
    setSummaryMd('');
    setArchiveMd('');
    setTopics({});
    setRawCount(0);
    setRecallResults(null);
    setNotice('');
    setError('');
  }, [accountId]);

  useEffect(() => {
    if (requestedConvKey) {
      void loadFiles(requestedConvKey);
      onClearRequested();
    } else if (!convKey && conversations.length > 0) {
      void loadFiles(conversations[0]);
    }
  }, [requestedConvKey, conversations.join('|'), accountId]);

  const handleSave = async () => {
    if (!convKey) return;
    setBusy('save');
    setNotice('');
    setError('');
    try {
      const saved = await apiRequest<MemoryFilesResponse>(
        `/api/accounts/${encodeURIComponent(accountId)}/memory/${encodeURIComponent(convKey)}`,
        {
          method: 'PUT',
          body: { memoryMd, summaryMd },
        },
      );
      setMemoryMd(saved.memoryMd ?? memoryMd);
      setSummaryMd(saved.summaryMd ?? summaryMd);
      setNotice(t('memorySaved'));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  const handleRecall = async () => {
    if (!convKey || !recallQuery.trim()) return;
    setBusy('recall');
    setError('');
    try {
      const qs = new URLSearchParams({ q: recallQuery.trim(), limit: '8' });
      const res = await apiRequest<{ snippets: MemorySnippet[] }>(
        `/api/accounts/${encodeURIComponent(accountId)}/memory/${encodeURIComponent(convKey)}/recall?${qs.toString()}`,
      );
      setRecallResults(res.snippets ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy('');
    }
  };

  const topicEntries = Object.entries(topics);

  return (
    <Card
      id="memory-section"
      title={t('memoryTitle')}
      desc={t('memoryDesc')}
      className="jk-span2"
      right={
        convKey ? (
          <div className="jk-actions">
            <span className="jk-badge">{convKey}</span>
            <span className="jk-badge">原话 {rawCount}</span>
            {topicEntries.length > 0 ? (
              <span className="jk-badge">Topics {topicEntries.length}</span>
            ) : null}
          </div>
        ) : null
      }
    >
      <div className="jk-form">
        <Field label={t('memorySelectConv')}>
          <select
            className="jk-select"
            value={conversations.includes(convKey) ? convKey : ''}
            onChange={(e) => e.target.value && void loadFiles(e.target.value)}
          >
            <option value="">{conversations.length > 0 ? '选择会话…' : t('none')}</option>
            {conversations.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('memoryCustomConv')}>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              className="jk-input"
              type="text"
              value={customKey}
              placeholder="dm:100000004"
              onChange={(e) => setCustomKey(e.target.value)}
            />
            <Btn
              disabled={!customKey.trim() || busy !== ''}
              onClick={() => void loadFiles(customKey)}
            >
              {t('memoryLoad')}
            </Btn>
          </div>
        </Field>
      </div>

      {!convKey ? (
        <div className="jk-empty">{t('memoryNoConv')}</div>
      ) : (
        <>
          <div className="jk-form">
            <Field label={t('memoryFactsLabel')}>
              <textarea
                className="jk-textarea"
                value={memoryMd}
                onChange={(e) => setMemoryMd(e.target.value)}
                placeholder="# Memory&#10;- [2026-12-11 | p:0.8 | src:manual] 对方喜欢喝拿铁"
              />
            </Field>
            <Field label={t('memorySummaryLabel')}>
              <textarea
                className="jk-textarea"
                value={summaryMd}
                onChange={(e) => setSummaryMd(e.target.value)}
                placeholder="---&#10;throughSeq: 0&#10;updatedAt: ...&#10;---&#10;&#10;近期对话摘要"
              />
            </Field>
          </div>

          <div className="jk-actions">
            <Btn kind="primary" disabled={busy !== ''} onClick={() => void handleSave()}>
              {busy === 'save' ? t('busy') : t('memorySave')}
            </Btn>
            <Btn disabled={busy !== ''} onClick={() => void loadFiles(convKey)}>
              {t('refresh')}
            </Btn>
            {notice ? <span className="jk-notice">{notice}</span> : null}
          </div>

          <div className="jk-divider" style={{ display: 'grid', gap: 8 }}>
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                className="jk-input"
                type="text"
                value={recallQuery}
                placeholder={t('memoryRecallPlaceholder')}
                onChange={(e) => setRecallQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleRecall();
                }}
              />
              <Btn disabled={!recallQuery.trim() || busy !== ''} onClick={() => void handleRecall()}>
                {busy === 'recall' ? t('busy') : t('memoryRecallBtn')}
              </Btn>
            </div>
            {recallResults !== null ? (
              recallResults.length === 0 ? (
                <p className="jk-note">{t('memoryRecallEmpty')}</p>
              ) : (
                <div className="jk-recall-list">
                  {recallResults.map((s, idx) => (
                    <div key={idx} className="jk-recall-item">
                      <span className="jk-badge">{s.source}</span>
                      <span>{s.text}</span>
                      {s.score !== undefined ? (
                        <span className="jk-note" style={{ marginLeft: 'auto' }}>
                          {s.score}
                        </span>
                      ) : null}
                    </div>
                  ))}
                </div>
              )
            ) : null}
          </div>

          {archiveMd.trim() ? (
            <details className="jk-divider">
              <summary className="jk-field-label" style={{ cursor: 'pointer' }}>
                {t('memoryArchiveLabel')}
              </summary>
              <textarea
                className="jk-textarea sm"
                readOnly
                value={archiveMd}
                style={{ marginTop: 8 }}
              />
            </details>
          ) : null}

          {topicEntries.length > 0 ? (
            <details className="jk-divider">
              <summary className="jk-field-label" style={{ cursor: 'pointer' }}>
                Topics ({topicEntries.map(([name]) => name).join(', ')})
              </summary>
              <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
                {topicEntries.map(([name, content]) => (
                  <div key={name}>
                    <div className="jk-mono" style={{ marginBottom: 4 }}>
                      topics/{name}
                    </div>
                    <textarea className="jk-textarea sm" readOnly value={content} />
                  </div>
                ))}
              </div>
            </details>
          ) : null}
        </>
      )}

      {error ? <p className="jk-error">{error}</p> : null}
    </Card>
  );
}
