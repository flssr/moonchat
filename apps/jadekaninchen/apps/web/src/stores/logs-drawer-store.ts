import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import {
  INITIAL_LOGS_DRAWER_STATE,
  type LogLevelFilter,
} from "../lib/log-filter.ts";

export interface LogsDrawerStoreState {
  open: boolean;
  accountFilter: string;
  level: LogLevelFilter;
  presetSeq: number;
}

export interface LogsDrawerStoreActions {
  openDrawer: () => void;
  toggleDrawer: () => void;
  openForError: (accountId: string) => void;
  closeDrawer: () => void;
  setFilter: (filter: {
    level?: LogLevelFilter;
    accountFilter?: string;
  }) => void;
}

export type LogsDrawerStore = LogsDrawerStoreState & LogsDrawerStoreActions;

export function createLogsDrawerStore(initial?: Partial<LogsDrawerStoreState>) {
  return createStore<LogsDrawerStore>()((set) => ({
    open: initial?.open ?? INITIAL_LOGS_DRAWER_STATE.open,
    accountFilter:
      initial?.accountFilter ?? INITIAL_LOGS_DRAWER_STATE.accountFilter,
    level: initial?.level ?? INITIAL_LOGS_DRAWER_STATE.levelPreset,
    presetSeq: initial?.presetSeq ?? INITIAL_LOGS_DRAWER_STATE.presetSeq,

    openDrawer: () => set({ open: true }),

    toggleDrawer: () => set((state) => ({ open: !state.open })),

    openForError: (accountId) =>
      set((state) => ({
        open: true,
        level: "error",
        accountFilter: accountId,
        // Incrementing lets the drawer distinguish repeated error jumps from manual filter edits.
        presetSeq: state.presetSeq + 1,
      })),

    closeDrawer: () => set({ open: false }),

    setFilter: (filter) =>
      set((state) => ({
        level: filter.level ?? state.level,
        accountFilter: filter.accountFilter ?? state.accountFilter,
      })),
  }));
}

export const logsDrawerStore = createLogsDrawerStore();

export function useLogsDrawerStore<T>(
  selector: (state: LogsDrawerStore) => T,
): T {
  return useStore(logsDrawerStore, selector);
}
