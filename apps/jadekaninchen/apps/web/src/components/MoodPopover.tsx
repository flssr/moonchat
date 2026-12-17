import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  clampMood,
  MOOD_BASELINE,
  MOOD_MIN,
  MOOD_MAX,
} from "../lib/mood-model.js";
import type { LocaleCode } from "../locale/index.js";
import type { MoodResponse } from "../types.js";
import {
  formatClock,
  moodIcon,
  moodLabelKey,
  Popover,
  Spinner,
  type Translator,
} from "./ui.js";

type MoodAction = "up" | "down" | "reset" | "save";

export function MoodPopover({
  t,
  locale,
  moodData,
  onSaveMood,
}: {
  t: Translator;
  locale: LocaleCode;
  moodData: MoodResponse | null;
  onSaveMood: (value: number, reason: string) => Promise<void>;
}) {
  const mood = moodData?.mood ?? {
    value: MOOD_BASELINE,
    level: "normal" as const,
    toneTag: null,
    reason: null,
    updatedAt: "",
  };
  const history = [...(moodData?.history ?? [])].slice(-5).reverse();

  const [open, setOpen] = useState(false);
  const [valueInput, setValueInput] = useState(mood.value);
  const [reasonInput, setReasonInput] = useState("");
  const [busy, setBusy] = useState<MoodAction | "">("");
  const [error, setError] = useState("");

  const chipRef = useRef<HTMLButtonElement | null>(null);
  const upRef = useRef<HTMLButtonElement | null>(null);

  // Polling may change the mood while closed; an open popover keeps the draft.
  useEffect(() => {
    if (!open) setValueInput(mood.value);
  }, [mood.value, open]);

  useEffect(() => {
    if (!open) return;
    upRef.current?.focus();
  }, [open]);

  const openPopover = () => {
    setValueInput(mood.value);
    setError("");
    setOpen(true);
  };

  const commit = async (
    nextValue: number,
    action: MoodAction,
    reason: string,
  ) => {
    if (busy) return;
    const previousValue = mood.value;
    const clamped = clampMood(nextValue);
    setBusy(action);
    setError("");
    setValueInput(clamped);
    try {
      await onSaveMood(clamped, reason);
      setReasonInput("");
    } catch (err) {
      setValueInput(previousValue);
      setError(
        t("moodUpdateFailed", {
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    } finally {
      setBusy("");
    }
  };

  const quick = (delta: number, action: MoodAction, label: string) => {
    const next =
      action === "reset" ? MOOD_BASELINE : clampMood(mood.value + delta);
    void commit(next, action, t("moodQuickReason", { action: label }));
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void commit(valueInput, "save", reasonInput.trim());
  };

  const label = t(moodLabelKey(mood.level));

  return (
    <>
      <button
        ref={chipRef}
        type="button"
        className="jk-mood-chip"
        title={t("moodChipTitle", { label, value: mood.value })}
        aria-label={t("moodChipAria", { label, value: mood.value })}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? setOpen(false) : openPopover())}
      >
        <span aria-hidden="true">{moodIcon(mood.level)}</span>
        <span className="jk-mood-chip-label">{label}</span>
        <span className="jk-mood-chip-value">{mood.value}</span>
      </button>

      <Popover
        open={open}
        anchorRef={chipRef}
        onClose={() => setOpen(false)}
        align="end"
        width={280}
        ariaLabel={t("moodAccount")}
        trapFocus
      >
        <div className="jk-mood-popover">
          <div className="jk-mood-popover-head">
            <span className="jk-field-label">{t("moodAccount")}</span>
            <span className="jk-note jk-num">
              {t("moodValue", { value: mood.value })}
            </span>
          </div>

          <div className="jk-mood-summary">
            <span className="jk-mood-emoji" aria-hidden="true">
              {moodIcon(mood.level)}
            </span>
            <div className="jk-mood-summary-text">
              <b>{label}</b>
              {mood.toneTag ? (
                <span className="jk-badge">{mood.toneTag}</span>
              ) : null}
              {mood.reason ? (
                <span className="jk-note" title={mood.reason}>
                  {t("moodReason", { reason: mood.reason })}
                </span>
              ) : null}
            </div>
            <div className="jk-mood-bar" aria-hidden="true">
              <i style={{ width: `${mood.value}%` }} />
            </div>
          </div>

          <div className="jk-actions">
            <button
              ref={upRef}
              type="button"
              className="jk-btn sm"
              disabled={busy !== ""}
              onClick={() => quick(10, "up", t("moodUp"))}
            >
              {busy === "up" ? <Spinner size={10} label={t("busy")} /> : null}
              +10
            </button>
            <button
              type="button"
              className="jk-btn sm"
              disabled={busy !== ""}
              onClick={() => quick(-10, "down", t("moodDown"))}
            >
              {busy === "down" ? <Spinner size={10} label={t("busy")} /> : null}
              −10
            </button>
            <button
              type="button"
              className="jk-btn sm"
              disabled={busy !== ""}
              onClick={() => quick(0, "reset", t("moodReset"))}
            >
              {busy === "reset" ? (
                <Spinner size={10} label={t("busy")} />
              ) : null}
              {t("moodReset")}
            </button>
          </div>

          <form className="jk-mood-form" onSubmit={submit}>
            <label className="jk-field">
              <span className="jk-field-label">{t("moodDirectLabel")}</span>
              <span className="jk-mood-range-row">
                <input
                  type="range"
                  min={MOOD_MIN}
                  max={MOOD_MAX}
                  step={1}
                  value={valueInput}
                  onChange={(event) =>
                    setValueInput(Number(event.target.value))
                  }
                />
                <input
                  className="jk-input jk-mood-number"
                  type="number"
                  min={MOOD_MIN}
                  max={MOOD_MAX}
                  value={valueInput}
                  onChange={(event) => {
                    const next = Number(event.target.value);
                    if (Number.isFinite(next)) setValueInput(next);
                  }}
                />
              </span>
            </label>
            <label className="jk-field">
              <span className="jk-field-label">{t("moodReasonLabel")}</span>
              <input
                className="jk-input"
                type="text"
                value={reasonInput}
                placeholder={t("moodReasonPlaceholder")}
                onChange={(event) => setReasonInput(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === "Enter" &&
                    (event.nativeEvent.isComposing || event.keyCode === 229)
                  ) {
                    event.preventDefault();
                  }
                }}
              />
            </label>
            <div className="jk-actions">
              <button
                type="submit"
                className="jk-btn primary sm"
                disabled={busy !== ""}
              >
                {busy === "save" ? (
                  <Spinner size={10} label={t("busy")} />
                ) : null}
                {t("moodSave")}
              </button>
            </div>
          </form>

          {error ? (
            <p className="jk-error" role="alert">
              {error}
            </p>
          ) : null}

          <div className="jk-mood-history">
            <span className="jk-field-label">{t("moodHistory")}</span>
            {history.length === 0 ? (
              <p className="jk-note">{t("moodHistoryEmpty")}</p>
            ) : (
              <ol className="jk-mood-timeline">
                {history.map((entry, index) => (
                  <li key={`${entry.at}-${index}`}>
                    <span className="jk-mood-timeline-time jk-num">
                      {formatClock(entry.at, locale)}
                    </span>
                    <span
                      className={
                        entry.delta >= 0
                          ? "jk-mood-timeline-delta up"
                          : "jk-mood-timeline-delta down"
                      }
                    >
                      {entry.delta >= 0 ? `+${entry.delta}` : entry.delta} →{" "}
                      {entry.value}
                    </span>
                    <span
                      className="jk-mood-timeline-why"
                      title={entry.reason || entry.source}
                    >
                      {entry.reason || entry.source}
                    </span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </div>
      </Popover>
    </>
  );
}
