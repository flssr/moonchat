import type { ConversationItem } from '../types.js';
import { Btn, Card, cx, formatTime, type Translator } from './ui.js';

export function ConversationsSection({
  t,
  conversations,
  onSelectMemoryConv,
}: {
  t: Translator;
  conversations: ConversationItem[];
  onSelectMemoryConv: (convKey: string) => void;
}) {
  return (
    <Card
      title={t('conversationsTitle')}
      desc={t('conversationsDesc')}
      className="jk-span2"
      right={<span className="jk-badge">{conversations.length}</span>}
    >
      {conversations.length === 0 ? (
        <div className="jk-empty">💬 {t('conversationsEmpty')}</div>
      ) : (
        <div className="jk-table-wrap">
          <table className="jk-table">
            <thead>
              <tr>
                <th>会话</th>
                <th>未读 / 状态</th>
                <th>{t('convLastActivity')}</th>
                <th>{t('convSessionBound')}</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody>
              {conversations.map((item) => (
                <tr key={item.conversationKey}>
                  <td>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <span className="jk-badge">
                        {item.conversationType === 'room' ? t('convTypeRoom') : t('convTypeDm')}
                      </span>
                      <code className="jk-mono" style={{ color: 'var(--text-primary)', fontWeight: 600 }}>
                        {item.conversationKey}
                      </code>
                    </div>
                    <div className="jk-note" style={{ marginTop: 2 }}>
                      seq {item.lastReadSeq}/{item.latestSeq} · 原话 {item.rawCount}
                    </div>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <span className={cx('jk-badge', item.unreadCount > 0 && 'ready')}>
                        {t('convUnread', { count: item.unreadCount })}
                      </span>
                      {item.pendingCount > 0 ? (
                        <span className="jk-badge syncing">
                          {t('convPending', { count: item.pendingCount })}
                        </span>
                      ) : null}
                      {item.isBacklog ? (
                        <span className="jk-badge warn">{t('convBacklog')}</span>
                      ) : null}
                      {item.inFlight ? (
                        <span className="jk-badge live">{t('convInFlight')}</span>
                      ) : null}
                    </div>
                  </td>
                  <td className="jk-mono">{formatTime(item.lastActivityAt)}</td>
                  <td className="jk-cell-wrap">
                    {item.acpSessionId ? (
                      <span className="jk-badge ok" title={item.acpSessionId}>
                        <code style={{ fontSize: 11 }}>{item.acpSessionId}</code>
                      </span>
                    ) : (
                      <span className="jk-note">{t('convSessionNone')}</span>
                    )}
                  </td>
                  <td>
                    <Btn small onClick={() => onSelectMemoryConv(item.conversationKey)}>
                      {t('convOpenMemory')}
                    </Btn>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
