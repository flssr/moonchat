/**
 * Pure keyboard helpers shared by the shell dispatcher, the command palette and
 * their unit tests. No DOM access: callers pass the event and their platform in.
 */

export type PlatformKind = "mac" | "other";

export interface ShortcutDefinition {
  /** Normalised lower-case key, e.g. `k`, `1`, `,`. */
  key: string;
  /** Ctrl on Windows/Linux, Meta (⌘) on macOS. */
  primary?: boolean;
  alt?: boolean;
  shift?: boolean;
  /** Plain (non-modifier) shortcuts stay inert while a text field has focus. */
  allowInInput?: boolean;
}

export interface ShortcutEventLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  target?: unknown;
}

/** Accepts an explicit UA so tests stay independent from the running browser. */
export function detectPlatform(userAgent?: string | null): PlatformKind {
  return typeof userAgent === "string" && /mac|iphone|ipad/i.test(userAgent)
    ? "mac"
    : "other";
}

export function primaryModifierLabel(platform: PlatformKind): string {
  return platform === "mac" ? "⌘" : "Ctrl";
}

export function formatShortcutLabel(
  key: string,
  platform: PlatformKind,
): string {
  const normalized = key === " " ? "Space" : key.toUpperCase();
  return `${primaryModifierLabel(platform)}+${normalized}`;
}

export function isComposingEvent(event: ShortcutEventLike): boolean {
  // keyCode 229 is what some IMEs report while the composition session is open.
  return event.isComposing === true || event.keyCode === 229;
}

export function isEditableTarget(target: unknown): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    getAttribute?: unknown;
  };
  const tag =
    typeof element.tagName === "string" ? element.tagName.toUpperCase() : "";
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (element.isContentEditable === true) return true;
  if (typeof element.getAttribute === "function") {
    try {
      return (
        (element.getAttribute as (name: string) => string | null)(
          "contenteditable",
        ) === "true"
      );
    } catch {
      return false;
    }
  }
  return false;
}

export function matchesShortcut(
  event: ShortcutEventLike,
  shortcut: ShortcutDefinition,
  platform: PlatformKind,
): boolean {
  if (isComposingEvent(event)) return false;

  const primaryDown =
    platform === "mac" ? event.metaKey === true : event.ctrlKey === true;
  if (shortcut.primary) {
    if (!primaryDown) return false;
    // Reject the other platform's modifier so Ctrl+Meta+K never double-fires.
    const secondaryDown =
      platform === "mac" ? event.ctrlKey === true : event.metaKey === true;
    if (secondaryDown) return false;
  } else if (primaryDown) {
    return false;
  }

  if ((shortcut.alt ?? false) !== (event.altKey === true)) return false;
  if ((shortcut.shift ?? false) !== (event.shiftKey === true)) return false;

  if (
    !shortcut.primary &&
    !shortcut.allowInInput &&
    isEditableTarget(event.target)
  ) {
    return false;
  }

  return event.key.toLowerCase() === shortcut.key.toLowerCase();
}

export interface CommandLike {
  id: string;
  label: string;
  group?: string;
  keywords?: readonly string[];
}

/**
 * Case-insensitive multi-term filter. Label hits outrank keyword hits, keyword
 * hits outrank group hits, and equal scores keep the caller's order.
 */
export function filterCommands<T extends CommandLike>(
  commands: readonly T[],
  query: string,
): T[] {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return [...commands];
  const terms = normalized.split(/\s+/).filter(Boolean);

  const scored: Array<{ command: T; score: number; index: number }> = [];
  commands.forEach((command, index) => {
    const label = command.label.toLowerCase();
    const group = (command.group ?? "").toLowerCase();
    const keywords = (command.keywords ?? []).map((keyword) =>
      keyword.toLowerCase(),
    );
    let score = 0;

    for (const term of terms) {
      if (label.startsWith(term)) score += 120;
      else if (label.includes(term)) score += 90;
      else if (keywords.some((keyword) => keyword === term)) score += 80;
      else if (keywords.some((keyword) => keyword.startsWith(term)))
        score += 70;
      else if (keywords.some((keyword) => keyword.includes(term))) score += 50;
      else if (group.includes(term)) score += 20;
      else return;
    }

    scored.push({ command, score, index });
  });

  return scored
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((entry) => entry.command);
}
