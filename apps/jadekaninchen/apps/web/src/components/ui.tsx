import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  formatDateTime,
  formatList,
  formatShortClock,
  type DictKey,
  type LocaleCode,
} from "../locale/index.js";
import type { HumanError, MoodLevel, SyncState } from "../types.js";

export type Translator = (
  key: DictKey,
  values?: Record<string, string | number>,
) => string;

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(" ");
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
    <section
      id={id}
      className={cx("jk-card", highlight && "highlight", className)}
    >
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
    <label className={cx("jk-field", wide && "wide")}>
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
      className={cx("jk-switch", on && "on")}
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
  type = "button",
  disabled,
  title,
  ariaLabel,
  onClick,
  children,
}: {
  kind?: "primary" | "danger";
  small?: boolean;
  type?: "button" | "submit";
  disabled?: boolean;
  title?: string;
  ariaLabel?: string;
  onClick?: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type={type}
      title={title}
      aria-label={ariaLabel}
      disabled={disabled}
      className={cx("jk-btn", kind, small && "sm")}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

export function stateClass(state: SyncState): string {
  switch (state) {
    case "LIVE":
      return "live";
    case "SYNCING":
      return "syncing";
    case "READY":
      return "ready";
    case "CONNECTING":
      return "connecting";
    default:
      return "disconnected";
  }
}

export function StateBadge({ state }: { state: SyncState }) {
  const cls = stateClass(state);
  return (
    <span className={cx("jk-badge", cls)}>
      <span className={cx("jk-dot", cls)} />
      {state}
    </span>
  );
}

const PIPELINE: Array<{ state: SyncState; cls: string }> = [
  { state: "CONNECTING", cls: "connecting" },
  { state: "READY", cls: "ready" },
  { state: "SYNCING", cls: "syncing" },
  { state: "LIVE", cls: "live" },
];

export function StateMachineBar({
  state,
  t,
}: {
  state: SyncState;
  t?: Translator;
}) {
  const currentIdx = PIPELINE.findIndex((s) => s.state === state);
  return (
    <div
      className="jk-sm"
      role="status"
      aria-label={t ? t("stateSyncLabel", { state }) : `Sync state: ${state}`}
    >
      {PIPELINE.map((step, idx) => {
        const active = idx === currentIdx;
        const done = currentIdx >= 0 && idx < currentIdx;
        return (
          <div
            key={step.state}
            className={cx(
              "jk-sm-step",
              active && "active",
              active && step.cls,
              done && "done",
            )}
          >
            {done ? "✓ " : ""}
            {step.state}
          </div>
        );
      })}
    </div>
  );
}

const MOOD_ICON: Record<MoodLevel, string> = {
  bright: "😄",
  good: "🙂",
  normal: "😐",
  low: "😔",
  sad: "😞",
};

export function moodIcon(level?: MoodLevel | string): string {
  return MOOD_ICON[(level as MoodLevel) ?? "normal"] ?? MOOD_ICON.normal;
}

export function moodLabelKey(level?: MoodLevel | string): DictKey {
  switch (level) {
    case "bright":
      return "moodBright";
    case "good":
      return "moodGood";
    case "low":
      return "moodLow";
    case "sad":
      return "moodSad";
    default:
      return "moodNormal";
  }
}

export function formatTime(
  ts?: string | number | null,
  locale: LocaleCode = "en",
): string {
  return formatDateTime(ts, locale);
}

export function formatClock(
  ts?: string | number | null,
  locale: LocaleCode = "en",
): string {
  return formatShortClock(ts, locale);
}

export function formatGroupNumberList(
  numbers: string[],
  locale: LocaleCode = "en",
): string {
  const shown = formatList(
    numbers.slice(0, 12).map((n) => `G${n}`),
    locale,
  );
  return numbers.length > 12 ? `${shown} …` : shown;
}

export function localizeHumanError(
  human: HumanError | null | undefined,
  t: Translator,
): HumanError | null {
  if (!human) return null;
  const code = human.code ?? human.category;
  switch (code) {
    case "rate_limit":
      return {
        ...human,
        title: t("humanErrorRateLimitTitle"),
        suggestion: t("humanErrorRateLimitSuggestion"),
      };
    case "acp_timeout":
      return {
        ...human,
        title: t("humanErrorAcpTimeoutTitle"),
        suggestion: t("humanErrorAcpTimeoutSuggestion"),
      };
    case "acp_failed":
    case "acp":
      return {
        ...human,
        title: t("humanErrorAcpFailedTitle"),
        suggestion: t("humanErrorAcpFailedSuggestion"),
      };
    case "auth":
      return {
        ...human,
        title: t("humanErrorAuthTitle"),
        suggestion: t("humanErrorAuthSuggestion"),
      };
    case "connection":
      return {
        ...human,
        title: t("humanErrorConnectionTitle"),
        suggestion: t("humanErrorConnectionSuggestion"),
      };
    case "unknown":
      return {
        ...human,
        title: t("humanErrorUnknownTitle"),
        suggestion: t("humanErrorUnknownSuggestion"),
      };
    default:
      return human;
  }
}

/* ── S1 primitives shared by the next slices ─────────────────────────────── */

export function Spinner({
  size = 14,
  label = "Loading",
}: {
  size?: number;
  label?: string;
}) {
  return (
    <span
      className="jk-spinner"
      role="status"
      aria-label={label}
      style={{ width: size, height: size }}
    />
  );
}

export function Skeleton({
  width = "100%",
  height = 12,
  className,
  style,
}: {
  width?: number | string;
  height?: number | string;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <span
      className={cx("jk-skeleton", className)}
      style={{ width, height, ...style }}
      aria-hidden="true"
    />
  );
}

export function InlineConfirm({
  message,
  confirmLabel,
  cancelLabel,
  tone = "danger",
  busy,
  focusCancel,
  onConfirm,
  onCancel,
}: {
  message: ReactNode;
  confirmLabel: string;
  cancelLabel: string;
  tone?: "danger" | "primary";
  busy?: boolean;
  /** Land focus on Cancel so a stray Enter cannot confirm a destructive action. */
  focusCancel?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancelRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (focusCancel) cancelRef.current?.focus();
  }, [focusCancel]);

  return (
    <div
      className="jk-confirm-bar"
      role="alertdialog"
      aria-label={typeof message === "string" ? message : undefined}
    >
      <span className="jk-confirm-msg">{message}</span>
      <div className="jk-actions">
        <Btn
          small
          kind={tone === "danger" ? "danger" : "primary"}
          disabled={busy}
          onClick={onConfirm}
        >
          {confirmLabel}
        </Btn>
        <button
          ref={cancelRef}
          type="button"
          className="jk-btn sm"
          disabled={busy}
          onClick={onCancel}
        >
          {cancelLabel}
        </button>
      </div>
    </div>
  );
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Drawer({
  open,
  title,
  side = "right",
  width,
  height,
  onClose,
  closeLabel = "Close",
  footer,
  initialFocusRef,
  children,
}: {
  open: boolean;
  title: string;
  side?: "right" | "bottom";
  width?: number | string;
  height?: number | string;
  onClose: () => void;
  closeLabel?: string;
  footer?: ReactNode;
  /** Focus this control on open instead of the drawer's first focusable node. */
  initialFocusRef?: RefObject<HTMLElement | null>;
  children?: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    triggerRef.current = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    const target = initialFocusRef?.current;
    const firstFocusable =
      target ?? panel?.querySelector<HTMLElement>(FOCUSABLE);
    (firstFocusable ?? panel)?.focus();
    return () => {
      triggerRef.current?.focus?.();
    };
  }, [open, initialFocusRef]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.stopPropagation();
        onClose();
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const trapFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Tab") return;
    const root = panelRef.current;
    if (!root) return;
    const nodes = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (nodes.length === 0) {
      event.preventDefault();
      return;
    }
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === root)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  if (!open) return null;

  return (
    <>
      <div
        className="jk-drawer-backdrop"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onClose();
        }}
      />
      <div
        ref={panelRef}
        className={cx("jk-drawer", side === "bottom" && "bottom")}
        style={{
          width: side === "bottom" ? undefined : width,
          height: side === "bottom" ? height : undefined,
        }}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onKeyDown={trapFocus}
      >
        <div className="jk-drawer-head">
          <h2>{title}</h2>
          <button
            type="button"
            className="jk-drawer-close"
            aria-label={closeLabel}
            onClick={onClose}
          >
            ×
          </button>
        </div>
        <div className="jk-drawer-body">{children}</div>
        {footer ? <div className="jk-drawer-foot">{footer}</div> : null}
      </div>
    </>
  );
}

export function Popover({
  open,
  anchorRef,
  onClose,
  align = "start",
  width = 280,
  ariaLabel,
  trapFocus,
  children,
}: {
  open: boolean;
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  align?: "start" | "end";
  width?: number;
  ariaLabel?: string;
  /** Keep Tab inside the dialog until Esc/outside-click closes it. */
  trapFocus?: boolean;
  children?: ReactNode;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const place = () => {
      const anchor = anchorRef.current;
      const panel = panelRef.current;
      if (!anchor) return;
      const rect = anchor.getBoundingClientRect();
      const panelWidth = Math.min(width, window.innerWidth - 16);
      const panelHeight = panel?.offsetHeight ?? 240;
      let left = align === "end" ? rect.right - panelWidth : rect.left;
      left = Math.max(8, Math.min(left, window.innerWidth - panelWidth - 8));
      let top = rect.bottom + 6;
      if (top + panelHeight > window.innerHeight - 8) {
        top = Math.max(8, rect.top - panelHeight - 6);
      }
      setPos({ top, left });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, anchorRef, align, width]);

  useEffect(() => {
    if (!open) return;
    const trigger = document.activeElement as HTMLElement | null;
    return () => {
      trigger?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.isComposing) {
        event.stopPropagation();
        onClose();
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (anchorRef.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onPointerDown);
    };
  }, [open, onClose, anchorRef]);

  if (!open) return null;

  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!trapFocus || event.key !== "Tab") return;
    const root = panelRef.current;
    if (!root) return;
    const nodes = Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE));
    if (nodes.length === 0) {
      event.preventDefault();
      return;
    }
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === root)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <div
      ref={panelRef}
      className="jk-popover"
      style={{ top: pos?.top ?? 0, left: pos?.left ?? 0, width }}
      role="dialog"
      aria-label={ariaLabel}
      tabIndex={-1}
      onKeyDown={onPanelKeyDown}
    >
      {children}
    </div>
  );
}

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: number;
  message: string;
  tone?: "info" | "error";
  action?: ToastAction;
}

export function ToastHost({
  toasts,
  onDismiss,
  regionLabel = "Notifications",
  dismissLabel = "Dismiss",
}: {
  toasts: ToastItem[];
  onDismiss: (id: number) => void;
  regionLabel?: string;
  dismissLabel?: string;
}) {
  if (toasts.length === 0) return null;
  return (
    <div className="jk-toast-host" role="region" aria-label={regionLabel}>
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={cx("jk-toast", toast.tone === "error" && "error")}
          role={toast.tone === "error" ? "alert" : "status"}
        >
          <span className="jk-toast-msg">{toast.message}</span>
          {toast.action ? (
            <Btn small onClick={toast.action.onClick}>
              {toast.action.label}
            </Btn>
          ) : null}
          <button
            type="button"
            className="jk-toast-close"
            aria-label={dismissLabel}
            onClick={() => onDismiss(toast.id)}
          >
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

export function CopyBtn({
  text,
  label,
  copiedLabel,
  title,
}: {
  text: string;
  label: string;
  copiedLabel: string;
  title?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timerRef.current), []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      return;
    }
    setCopied(true);
    window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <Btn small title={title ?? label} onClick={() => void copy()}>
      {copied ? copiedLabel : label}
    </Btn>
  );
}
