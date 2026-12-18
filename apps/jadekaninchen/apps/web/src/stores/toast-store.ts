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

export const toastStore = createToastStore();

export function useToastStore<T>(selector: (state: ToastStore) => T): T {
  return useStore(toastStore, selector);
}
