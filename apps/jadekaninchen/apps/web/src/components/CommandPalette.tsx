import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { filterCommands, type CommandLike } from "../lib/shortcuts.js";
import { cx, type Translator } from "./ui.js";

export interface PaletteCommand extends CommandLike {
  hint?: string;
  run: () => void;
}

export function CommandPalette({
  t,
  open,
  commands,
  onClose,
}: {
  t: Translator;
  open: boolean;
  commands: PaletteCommand[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const filtered = useMemo(
    () => filterCommands(commands, query),
    [commands, query],
  );
  const active =
    filtered.length === 0 ? 0 : Math.min(activeIndex, filtered.length - 1);

  useEffect(() => {
    if (!open) return;
    openerRef.current = document.activeElement as HTMLElement | null;
    setQuery("");
    setActiveIndex(0);
    const focusTimer = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(focusTimer);
      openerRef.current?.focus?.();
    };
  }, [open]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const node = document.getElementById(`jk-cmd-option-${active}`);
    node?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  if (!open) return null;

  const run = (command: PaletteCommand | undefined) => {
    if (!command) return;
    onClose();
    command.run();
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === "Tab") {
      // Lock focus inside the dialog: the search input is the only tab stop.
      event.preventDefault();
      inputRef.current?.focus();
      return;
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (filtered.length > 0)
        setActiveIndex((prev) => (prev + 1) % filtered.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (filtered.length > 0) {
        setActiveIndex(
          (prev) => (prev - 1 + filtered.length) % filtered.length,
        );
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      run(filtered[active]);
    }
  };

  let lastGroup = "";

  return (
    <div
      className="jk-cmd-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="jk-cmd-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("commandOpen")}
        onKeyDown={onKeyDown}
      >
        <div className="jk-cmd-search">
          <span className="jk-cmd-search-icon" aria-hidden="true">
            ⌕
          </span>
          <input
            ref={inputRef}
            className="jk-cmd-input"
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="jk-cmd-list"
            aria-autocomplete="list"
            aria-activedescendant={
              filtered.length > 0 ? `jk-cmd-option-${active}` : undefined
            }
            placeholder={t("commandPlaceholder")}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <kbd className="jk-kbd">Esc</kbd>
        </div>

        <div
          id="jk-cmd-list"
          ref={listRef}
          className="jk-cmd-list"
          role="listbox"
        >
          {filtered.length === 0 ? (
            <div className="jk-cmd-empty">{t("commandEmpty")}</div>
          ) : (
            filtered.map((command, index) => {
              const showGroup =
                command.group !== undefined && command.group !== lastGroup;
              lastGroup = command.group ?? lastGroup;
              return (
                <div key={command.id}>
                  {showGroup ? (
                    <div className="jk-cmd-group" role="presentation">
                      {command.group}
                    </div>
                  ) : null}
                  <button
                    id={`jk-cmd-option-${index}`}
                    type="button"
                    role="option"
                    aria-selected={index === active}
                    className={cx(
                      "jk-cmd-item",
                      index === active && "is-active",
                    )}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => run(command)}
                  >
                    <span className="jk-cmd-item-title">{command.label}</span>
                    {command.hint ? (
                      <span className="jk-cmd-item-hint">{command.hint}</span>
                    ) : null}
                  </button>
                </div>
              );
            })
          )}
        </div>

        <div className="jk-cmd-footer">
          <span>{t("commandKeyHint")}</span>
          <kbd className="jk-kbd">↑</kbd>
          <kbd className="jk-kbd">↓</kbd>
          <span>{t("commandKeyNavigate")}</span>
          <kbd className="jk-kbd">Enter</kbd>
          <span>{t("commandKeyRun")}</span>
          <kbd className="jk-kbd">Esc</kbd>
          <span>{t("commandKeyClose")}</span>
        </div>
      </div>
    </div>
  );
}
