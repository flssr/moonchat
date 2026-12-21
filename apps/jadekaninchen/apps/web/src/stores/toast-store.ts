import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

export type ToastTone = "info" | "error";

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  action?: ToastAction;
}

export const MAX_VISIBLE_TOASTS = 3;

export interface ToastState {
  toasts: ToastItem[];
  nextId: number;
}

export interface ToastActions {
  push: (message: string, tone?: ToastTone, action?: ToastAction) => number;
  dismiss: (id: number) => void;
  clearAll: () => void;
}

export type ToastStore = ToastState & ToastActions;

export function createToastStore() {
  return createStore<ToastStore>()((set, get) => ({
    toasts: [],
    nextId: 1,

    // Auto-dismiss timers stay in the UI host layer so the store remains pure and testable.
    push: (message, tone = "info", action) => {
      const id = get().nextId;
      const item: ToastItem = action
        ? { id, message, tone, action }
        : { id, message, tone };
      set((state) => ({
        nextId: state.nextId + 1,
        toasts: [...state.toasts.slice(-(MAX_VISIBLE_TOASTS - 1)), item],
      }));
      return id;
    },

    dismiss: (id) =>
      set((state) => ({
        toasts: state.toasts.filter((toast) => toast.id !== id),
      })),

    clearAll: () => set({ toasts: [] }),
  }));
}

export const TOAST_DURATION_MS = 4_000;

export interface ToastTimerScheduler<THandle = unknown> {
  schedule: (cb: () => void, ms: number) => THandle;
  cancel: (handle: THandle) => void;
}

export interface ToastDispatcher {
  push: (message: string, tone?: ToastTone, action?: ToastAction) => number;
  dismiss: (id: number) => void;
  clearAll: () => void;
}

/** Coordinates auto-dismiss timers outside the pure store so unmount cleanup is unnecessary. */
export function createToastDispatcher<THandle = unknown>(
  store: { getState: () => ToastStore },
  options?: {
    durationMs?: number;
    scheduler?: ToastTimerScheduler<THandle>;
  },
): ToastDispatcher {
  const durationMs = options?.durationMs ?? TOAST_DURATION_MS;
  const scheduler =
    options?.scheduler ??
    ({
      schedule: (cb, ms) => setTimeout(cb, ms) as unknown as THandle,
      cancel: (handle) =>
        clearTimeout(handle as unknown as ReturnType<typeof setTimeout>),
    } satisfies ToastTimerScheduler<THandle>);
  const timers = new Map<number, THandle>();

  const cancelTimer = (id: number) => {
    const handle = timers.get(id);
    if (handle === undefined) return;
    scheduler.cancel(handle);
    timers.delete(id);
  };

  return {
    push: (message, tone = "info", action) => {
      const id = store.getState().push(message, tone, action);
      const visible = new Set(store.getState().toasts.map((item) => item.id));
      for (const activeId of timers.keys()) {
        if (!visible.has(activeId)) cancelTimer(activeId);
      }
      const handle = scheduler.schedule(() => {
        timers.delete(id);
        store.getState().dismiss(id);
      }, durationMs);
      timers.set(id, handle);
      return id;
    },
    dismiss: (id) => {
      cancelTimer(id);
      store.getState().dismiss(id);
    },
    clearAll: () => {
      for (const handle of timers.values()) scheduler.cancel(handle);
      timers.clear();
      store.getState().clearAll();
    },
  };
}

export const toastStore = createToastStore();
export const toastDispatcher = createToastDispatcher(toastStore);

export function useToastStore<T>(selector: (state: ToastStore) => T): T {
  return useStore(toastStore, selector);
}
