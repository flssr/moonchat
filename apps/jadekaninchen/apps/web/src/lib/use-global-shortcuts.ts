import { useEffect, useRef } from "react";
import { authStore, logsDrawerStore, workspaceStore } from "../stores/index.ts";
import type { ViewKey } from "./navigation.ts";
import {
  isComposingEvent,
  matchesShortcut,
  type PlatformKind,
} from "./shortcuts.ts";

export interface GlobalShortcutOptions {
  platform: PlatformKind;
  showOnboarding: boolean;
  checkedCount: number;
  onRequestView: (view: ViewKey) => void;
}

const VIEW_SHORTCUTS: ReadonlyArray<readonly [string, ViewKey]> = [
  ["1", "overview"],
  ["2", "conversations"],
  ["3", "presets"],
  ["4", "settings"],
  [",", "settings"],
];

/** Registers shell-wide keyboard shortcuts and layered Escape dismissal. */
export function useGlobalShortcuts(options: GlobalShortcutOptions): void {
  const optionsRef = useRef(options);
  optionsRef.current = options;

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (authStore.getState().authNeeded) return;
      if (isComposingEvent(event)) return;

      const { platform, showOnboarding, checkedCount, onRequestView } =
        optionsRef.current;
      const ws = workspaceStore.getState();

      if (event.key === "Escape") {
        // Close only the top-most overlay; stop propagation so lower layers stay open.
        if (ws.commandOpen) {
          event.preventDefault();
          event.stopPropagation();
          ws.setCommandOpen(false);
        } else if (ws.connectionDrawerOpen) {
          event.preventDefault();
          event.stopPropagation();
          ws.setConnectionDrawerOpen(false);
        } else if (
          !logsDrawerStore.getState().open &&
          !showOnboarding &&
          !ws.batchRunning &&
          checkedCount > 0
        ) {
          // Never clear selection while the logs drawer or a modal owns Esc.
          event.preventDefault();
          ws.clearCheckedAccounts();
        }
        return;
      }

      if (matchesShortcut(event, { key: "k", primary: true }, platform)) {
        event.preventDefault();
        ws.setCommandOpen(!ws.commandOpen);
        return;
      }

      for (const [key, view] of VIEW_SHORTCUTS) {
        if (matchesShortcut(event, { key, primary: true }, platform)) {
          event.preventDefault();
          onRequestView(view);
          return;
        }
      }

      if (matchesShortcut(event, { key: "b", primary: true }, platform)) {
        event.preventDefault();
        ws.toggleRail();
        return;
      }

      if (matchesShortcut(event, { key: "j", primary: true }, platform)) {
        event.preventDefault();
        logsDrawerStore.getState().toggleDrawer();
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [options.platform]);
}
