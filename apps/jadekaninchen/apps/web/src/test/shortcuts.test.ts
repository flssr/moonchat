import assert from "node:assert/strict";
import test from "node:test";
import {
  detectPlatform,
  filterCommands,
  formatShortcutLabel,
  isComposingEvent,
  isEditableTarget,
  matchesShortcut,
  type CommandLike,
} from "../lib/shortcuts.ts";

const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Safari/537.36";
const WIN_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";

test("detectPlatform recognises macOS user agents only", () => {
  assert.equal(detectPlatform(MAC_UA), "mac");
  assert.equal(detectPlatform(WIN_UA), "other");
  assert.equal(detectPlatform(""), "other");
  assert.equal(detectPlatform(null), "other");
  assert.equal(detectPlatform(undefined), "other");
});

test("formatShortcutLabel uses the platform primary modifier", () => {
  assert.equal(formatShortcutLabel("k", "mac"), "⌘+K");
  assert.equal(formatShortcutLabel("k", "other"), "Ctrl+K");
  assert.equal(formatShortcutLabel(",", "other"), "Ctrl+,");
});

test("matchesShortcut requires the platform primary modifier", () => {
  const base = { key: "k", primary: true };
  assert.equal(matchesShortcut({ key: "k", metaKey: true }, base, "mac"), true);
  assert.equal(
    matchesShortcut({ key: "k", ctrlKey: true }, base, "mac"),
    false,
  );
  assert.equal(
    matchesShortcut({ key: "k", ctrlKey: true }, base, "other"),
    true,
  );
  assert.equal(
    matchesShortcut({ key: "k", metaKey: true }, base, "other"),
    false,
  );
  assert.equal(matchesShortcut({ key: "k" }, base, "other"), false);
});

test("matchesShortcut rejects extra modifier combinations", () => {
  assert.equal(
    matchesShortcut(
      { key: "k", ctrlKey: true, shiftKey: true },
      { key: "k", primary: true },
      "other",
    ),
    false,
  );
  assert.equal(
    matchesShortcut(
      { key: "k", ctrlKey: true, altKey: true },
      { key: "k", primary: true },
      "other",
    ),
    false,
  );
  assert.equal(
    matchesShortcut(
      { key: "k", ctrlKey: true, metaKey: true },
      { key: "k", primary: true },
      "other",
    ),
    false,
  );
});

test("IME composition events never match shortcuts", () => {
  assert.equal(isComposingEvent({ key: "k", isComposing: true }), true);
  assert.equal(isComposingEvent({ key: "Process", keyCode: 229 }), true);
  for (const composing of [
    { key: "k", ctrlKey: true, isComposing: true },
    { key: "1", ctrlKey: true, keyCode: 229 },
    { key: "Escape", isComposing: true },
  ]) {
    assert.equal(
      matchesShortcut(
        composing,
        { key: composing.key, primary: true },
        "other",
      ),
      false,
    );
  }
});

test("plain shortcuts respect editable targets while primary shortcuts still fire", () => {
  const input = { tagName: "INPUT", isContentEditable: false };
  const textarea = { tagName: "textarea" };
  const div = { tagName: "DIV" };
  assert.equal(isEditableTarget(input), true);
  assert.equal(isEditableTarget(textarea), true);
  assert.equal(isEditableTarget(div), false);
  assert.equal(isEditableTarget({ isContentEditable: true }), true);
  assert.equal(isEditableTarget(null), false);

  assert.equal(
    matchesShortcut({ key: "/", target: input }, { key: "/" }, "other"),
    false,
  );
  assert.equal(
    matchesShortcut(
      { key: "/", target: input },
      { key: "/", allowInInput: true },
      "other",
    ),
    true,
  );
  assert.equal(
    matchesShortcut(
      { key: "1", ctrlKey: true, target: input },
      { key: "1", primary: true },
      "other",
    ),
    true,
  );
});

const COMMANDS: CommandLike[] = [
  {
    id: "view:settings",
    label: "前往设置",
    group: "导航",
    keywords: ["settings", "config"],
  },
  {
    id: "account:bunny",
    label: "切换到 兔子一号",
    group: "账号",
    keywords: ["bunny", "兔子一号"],
  },
  {
    id: "action:logs",
    label: "打开日志",
    group: "操作",
    keywords: ["logs", "log"],
  },
];

test("filterCommands returns every command for a blank query", () => {
  assert.deepEqual(
    filterCommands(COMMANDS, "   ").map((command) => command.id),
    ["view:settings", "account:bunny", "action:logs"],
  );
});

test("filterCommands matches Chinese labels and English keywords", () => {
  assert.deepEqual(
    filterCommands(COMMANDS, "设置").map((command) => command.id),
    ["view:settings"],
  );
  assert.deepEqual(
    filterCommands(COMMANDS, "log").map((command) => command.id),
    ["action:logs"],
  );
  assert.deepEqual(
    filterCommands(COMMANDS, "兔子一号").map((command) => command.id),
    ["account:bunny"],
  );
  assert.deepEqual(
    filterCommands(COMMANDS, "settings").map((command) => command.id),
    ["view:settings"],
  );
});

test("filterCommands ranks label hits above keyword and group hits", () => {
  const ranked: CommandLike[] = [
    { id: "group-hit", label: "日志", group: "设置" },
    { id: "keyword-hit", label: "刷新数据", keywords: ["设置"] },
    { id: "label-hit", label: "设置" },
  ];
  assert.deepEqual(
    filterCommands(ranked, "设置").map((command) => command.id),
    ["label-hit", "keyword-hit", "group-hit"],
  );
  assert.deepEqual(filterCommands(COMMANDS, "没有这个命令"), []);
});
