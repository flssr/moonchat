export type ViewKey = 'overview' | 'conversations' | 'presets' | 'settings';

export const VIEW_KEYS: readonly ViewKey[] = ['overview', 'conversations', 'presets', 'settings'];

export const VIEW_STORAGE_KEY = 'jadekaninchen.view';
export const RAIL_STORAGE_KEY = 'jadekaninchen.railCollapsed';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface InitialViewInput {
  hash?: string | null;
  stored?: string | null;
  /** Browser debug panel honours `location.hash`; Electron relies on storage only. */
  allowHash: boolean;
}

export function isViewKey(value: unknown): value is ViewKey {
  return typeof value === 'string' && (VIEW_KEYS as readonly string[]).includes(value);
}

/** Accepts `#/presets`, `#presets`, `/presets` and `presets`; anything else returns null. */
export function parseViewFromHash(hash: string | null | undefined): ViewKey | null {
  if (!hash) return null;
  const cleaned = hash
    .trim()
    .replace(/^#/, '')
    .replace(/^\//, '')
    .replace(/[/?#].*$/, '')
    .toLowerCase();
  return isViewKey(cleaned) ? cleaned : null;
}

export function viewToHash(view: ViewKey): string {
  return `#/${view}`;
}

function safeGet(storage: StorageLike | null | undefined, key: string): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(storage: StorageLike | null | undefined, key: string, value: string): void {
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch {
    // private mode or denied storage: state still lives in memory
  }
}

export function readStoredView(storage: StorageLike | null | undefined): ViewKey {
  const raw = safeGet(storage, VIEW_STORAGE_KEY);
  return isViewKey(raw) ? raw : 'overview';
}

export function writeStoredView(storage: StorageLike | null | undefined, view: ViewKey): void {
  safeSet(storage, VIEW_STORAGE_KEY, view);
}

/** Only an explicit `1` counts as collapsed so a corrupt value keeps the rail open. */
export function readRailCollapsed(storage: StorageLike | null | undefined): boolean {
  return safeGet(storage, RAIL_STORAGE_KEY) === '1';
}

export function writeRailCollapsed(
  storage: StorageLike | null | undefined,
  collapsed: boolean,
): void {
  safeSet(storage, RAIL_STORAGE_KEY, collapsed ? '1' : '0');
}

/** Hash wins in browser mode; invalid hash falls back to storage, then `overview`. */
export function resolveInitialView({ hash, stored, allowHash }: InitialViewInput): ViewKey {
  if (allowHash) {
    const fromHash = parseViewFromHash(hash);
    if (fromHash) return fromHash;
  }
  return isViewKey(stored) ? stored : 'overview';
}

export function formatClockTime(ts: string | number | Date | null | undefined): string {
  if (ts === null || ts === undefined || ts === '') return '--:--:--';
  const date = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(date.getTime())) return '--:--:--';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Compact relative label for metadata rows; future or invalid timestamps degrade to `—`. */
export function formatRelativeTime(
  ts: string | number | Date | null | undefined,
  now: number = Date.now(),
): string {
  if (ts === null || ts === undefined) return '—';
  const date = ts instanceof Date ? ts : new Date(ts);
  const deltaMs = now - date.getTime();
  if (Number.isNaN(deltaMs)) return '—';
  if (deltaMs < 0) return '—';
  const minutes = Math.floor(deltaMs / 60_000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days} 天前`;
  return formatClockTime(date);
}