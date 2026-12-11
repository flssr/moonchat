import type { ReactNode } from 'react';
import type { DictKey } from '../locale/index.js';
import type { MoodLevel, SyncState } from '../types.js';

export type Translator = (key: DictKey, values?: Record<string, string | number>) => string;

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ');
}

export function RabbitIcon({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8.2 9.7C6.6 7.3 6.2 4.7 7.1 3.9c.9-.9 2.6.2 3.5 2.5" />
      <path d="M15.8 9.7c1.6-2.4 2-5 1.1-5.8-.9-.9-2.6.2-3.5 2.5" />
      <path d="M4.5 14.2c0-3.4 3.4-5.6 7.5-5.6s7.5 2.2 7.5 5.6c0 3.1-3.3 5.1-7.5 5.1s-7.5-2-7.5-5.1z" />
      <circle cx={9.2} cy={13.6} r={0.8} fill="currentColor" stroke="none" />
      <circle cx={14.8} cy={13.6} r={0.8} fill="currentColor" stroke="none" />
      <path d="M12 16.1l-.8-.8h1.6z" fill="currentColor" stroke="none" />
    </svg>
  );
}

export function Card({
  id,
  title,
  desc,
  right,
  className,
  highlight,
  children,
}: {
  id?: string;
  title?: string;
  desc?: string;
  right?: ReactNode;
  className?: string;
  highlight?: boolean;
  children?: ReactNode;
}) {
  return (
    <section id={id} className={cx('jk-card', highlight && 'highlight', className)}>
      {title ? (
        <div className="jk-card-head">
          <h2>{title}</h2>
          <div className="jk-spacer" />
          {right}
        </div>
      ) : null}
      {desc ? <p className="jk-desc">{desc}</p> : null}
      {children}
    </section>
  );
}

export function Field({
  label,
  hint,
  wide,
  children,
}: {
  label: string;
  hint?: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <label className={cx('jk-field', wide && 'wide')}>
      <span className="jk-field-label">{label}</span>
      {children}
      {hint ? <span className="jk-field-hint">{hint}</span> : null}
    </label>
  );
}

export function Switch({
  on,
  onChange,
  disabled,
  label,
}: {
  on: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <button
      type="button"
      className={cx('jk-switch', on && 'on')}
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => !disabled && onChange(!on)}
    />
  );
}

export function Btn({
  kind,
  small,
  type = 'button',
  disabled,
  title,
  onClick,
  children,
}: {
  kind?: 'primary' | 'danger';
  small?: boolean;
  type?: 'button' | 'submit';
  disabled?: boolean;
  title?: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type={type}
      title={title}
      disabled={disabled}
      className={cx('jk-btn', kind, small && 'sm')}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function stateClass(state: SyncState): string {
  switch (state) {
    case 'LIVE':
      return 'live';
    case 'SYNCING':
      return 'syncing';
    case 'READY':
      return 'ready';
    case 'CONNECTING':
      return 'connecting';
    default:
      return 'disconnected';
  }
}

export function StateBadge({ state }: { state: SyncState }) {
  const cls = stateClass(state);
  return (
    <span className={cx('jk-badge', cls)}>
      <span className={cx('jk-dot', cls)} />
      {state}
    </span>
  );
}

const PIPELINE: Array<{ state: SyncState; cls: string }> = [
  { state: 'CONNECTING', cls: 'connecting' },
  { state: 'READY', cls: 'ready' },
  { state: 'SYNCING', cls: 'syncing' },
  { state: 'LIVE', cls: 'live' },
];

export function StateMachineBar({ state }: { state: SyncState }) {
  const currentIdx = PIPELINE.findIndex((s) => s.state === state);
  return (
    <div className="jk-sm" role="status" aria-label={`Sync state: ${state}`}>
      {PIPELINE.map((step, idx) => {
        const active = idx === currentIdx;
        const done = currentIdx >= 0 && idx < currentIdx;
        return (
          <div
            key={step.state}
            className={cx('jk-sm-step', active && 'active', active && step.cls, done && 'done')}
          >
            {done ? '✓ ' : ''}
            {step.state}
          </div>
        );
      })}
    </div>
  );
}

const MOOD_ICON: Record<MoodLevel, string> = {
  bright: '😄',
  good: '🙂',
  normal: '😐',
  low: '😔',
  sad: '😞',
};

export function moodIcon(level?: MoodLevel | string): string {
  return MOOD_ICON[(level as MoodLevel) ?? 'normal'] ?? MOOD_ICON.normal;
}

export function moodLabelKey(level?: MoodLevel | string): DictKey {
  switch (level) {
    case 'bright':
      return 'moodBright';
    case 'good':
      return 'moodGood';
    case 'low':
      return 'moodLow';
    case 'sad':
      return 'moodSad';
    default:
      return 'moodNormal';
  }
}

export function formatTime(ts?: string | number | null): string {
  if (!ts) return '—';
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString();
}

export function formatClock(ts?: string | number | null): string {
  if (!ts) return '—';
  const d = new Date(ts);
  return Number.isNaN(d.getTime())
    ? '—'
    : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function parseGroupNumbers(value: string): string[] {
  return [
    ...new Set(
      String(value ?? '')
        .split(/[,，\s]+/)
        .map((item) => item.trim().replace(/^[Gg]/, ''))
        .filter((item) => /^\d+$/.test(item)),
    ),
  ];
}

export function formatGroupNumberList(numbers: string[]): string {
  const shown = numbers.slice(0, 12).map((n) => `G${n}`).join('、');
  return numbers.length > 12 ? `${shown} …` : shown;
}
