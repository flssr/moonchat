import assert from "node:assert/strict";
import test from "node:test";
import {
  BACKLOG_MIN_MS,
  buildConfigPayload,
  CUSTOM_TIMEZONE,
  draftFromConfig,
  formatDurationHuman,
  isPresetTimezone,
  isSettingsDirty,
  isSettingsTabDirty,
  isValidTimezone,
  settingsErrors,
  timezoneSelectValue,
  usagePercent,
} from "../lib/settings-model.ts";
import type { GlobalConfig } from "../types.ts";

const CONFIG: GlobalConfig = {
  controlHost: "127.0.0.1",
  controlPort: 17890,
  timezone: "Asia/Shanghai",
  language: "zh-CN",
  defaultApiBase: "https://api.mondchat.com",
  workspaceRoot: "",
  backlogThresholdMs: 30 * 60 * 1000,
  debounceMs: 3000,
  chunkPauseMs: 400,
};

test("a draft mirrored from config is clean", () => {
  const draft = draftFromConfig(CONFIG);
  assert.equal(isSettingsDirty(draft, CONFIG), false);
  assert.equal(isSettingsTabDirty(draft, CONFIG, "general"), false);
  assert.equal(isSettingsTabDirty(draft, CONFIG, "runtime"), false);
  assert.deepEqual(settingsErrors(draft), []);
});

test("there is nothing to compare before the first config arrives", () => {
  const draft = draftFromConfig(null);
  assert.equal(isSettingsDirty(draft, null), false);
  assert.equal(isSettingsTabDirty(draft, null, "general"), false);
});

test("dirty detection ignores surrounding whitespace but catches real edits", () => {
  const draft = draftFromConfig(CONFIG);
  assert.equal(
    isSettingsDirty({ ...draft, timezone: " Asia/Shanghai " }, CONFIG),
    false,
  );
  assert.equal(
    isSettingsDirty(
      { ...draft, defaultApiBase: "https://api.mondchat.com " },
      CONFIG,
    ),
    false,
  );
  assert.equal(
    isSettingsDirty({ ...draft, workspaceRoot: "   " }, CONFIG),
    false,
  );

  assert.equal(isSettingsDirty({ ...draft, language: "en-US" }, CONFIG), true);
  assert.equal(
    isSettingsDirty(
      { ...draft, defaultApiBase: "https://example.com" },
      CONFIG,
    ),
    true,
  );
  assert.equal(
    isSettingsDirty({ ...draft, workspaceRoot: "D:/work" }, CONFIG),
    true,
  );
  assert.equal(isSettingsDirty({ ...draft, timezone: "UTC" }, CONFIG), true);
});

test("tab dirty markers only cover tabs that edit the saved config", () => {
  const draft = draftFromConfig(CONFIG);

  const general = { ...draft, timezone: "UTC" };
  assert.equal(isSettingsTabDirty(general, CONFIG, "general"), true);
  assert.equal(isSettingsTabDirty(general, CONFIG, "runtime"), false);
  assert.equal(isSettingsTabDirty(general, CONFIG, "desktop"), false);
  assert.equal(isSettingsTabDirty(general, CONFIG, "cost"), false);

  const runtime = { ...draft, debounceMs: 5000 };
  assert.equal(isSettingsTabDirty(runtime, CONFIG, "runtime"), true);
  assert.equal(isSettingsTabDirty(runtime, CONFIG, "general"), false);
  assert.equal(isSettingsDirty(runtime, CONFIG), true);
});

test("save payload trims text, coerces numbers, and becomes clean once applied", () => {
  const draft = {
    ...draftFromConfig(CONFIG),
    timezone: " Asia/Tokyo ",
    defaultApiBase: " https://api.example.com ",
    workspaceRoot: " D:/workspace ",
    debounceMs: 5000,
    chunkPauseMs: 250,
    backlogThresholdMs: 1800000,
  };

  const payload = buildConfigPayload(draft);
  assert.equal(payload.timezone, "Asia/Tokyo");
  assert.equal(payload.defaultApiBase, "https://api.example.com");
  assert.equal(payload.workspaceRoot, "D:/workspace");
  assert.equal(payload.debounceMs, 5000);
  assert.equal(payload.chunkPauseMs, 250);

  const saved = { ...CONFIG, ...payload };
  assert.equal(isSettingsDirty(draft, saved), false);
  assert.deepEqual(settingsErrors(draft), []);
});

test("durations render in human units across all four locales", () => {
  assert.equal(formatDurationHuman(3000, "zh"), "3 秒");
  assert.equal(formatDurationHuman(400, "zh"), "0.4 秒");
  assert.equal(formatDurationHuman(1_800_000, "zh"), "30 分钟");
  assert.equal(formatDurationHuman(3_600_000, "zh"), "1 小时");
  assert.equal(formatDurationHuman(0, "zh"), "0 秒");
  assert.equal(formatDurationHuman(90_000, "en"), "1.5 min");
  assert.equal(formatDurationHuman(3000, "en"), "3 s");
  assert.equal(formatDurationHuman(1_800_000, "ja"), "30 分");
  assert.equal(formatDurationHuman(3_600_000, "de"), "1 Std.");
  assert.equal(formatDurationHuman(-1), "—");
});

test("common timezones map to presets and anything else is custom", () => {
  assert.equal(isPresetTimezone("Asia/Shanghai"), true);
  assert.equal(isPresetTimezone("UTC"), true);
  assert.equal(isPresetTimezone("Europe/Berlin"), false);
  assert.equal(timezoneSelectValue("Asia/Tokyo"), "Asia/Tokyo");
  assert.equal(timezoneSelectValue("Europe/Berlin"), CUSTOM_TIMEZONE);
  assert.equal(timezoneSelectValue(""), CUSTOM_TIMEZONE);

  assert.equal(isValidTimezone("Asia/Shanghai"), true);
  assert.equal(isValidTimezone("Europe/Berlin"), true);
  assert.equal(isValidTimezone("UTC"), true);
  assert.equal(isValidTimezone("Mars/Olympus"), false);
  assert.equal(isValidTimezone("  "), false);
});

test("field validation reports timezone, API Base and numeric bounds in order", () => {
  const base = draftFromConfig(CONFIG);

  assert.deepEqual(
    settingsErrors({ ...base, timezone: "" }).map((error) => error.messageKey),
    ["settingsErrTimezone"],
  );
  assert.deepEqual(
    settingsErrors({ ...base, defaultApiBase: "api.mondchat.com" }).map(
      (error) => error.messageKey,
    ),
    ["settingsErrApiBase"],
  );

  const negative = settingsErrors({
    ...base,
    debounceMs: -1,
    chunkPauseMs: -5,
  });
  assert.deepEqual(
    negative.map((error) => error.field),
    ["debounceMs", "chunkPauseMs"],
  );

  assert.deepEqual(
    settingsErrors({ ...base, backlogThresholdMs: BACKLOG_MIN_MS - 1 }).map(
      (error) => error.field,
    ),
    ["backlogThresholdMs"],
  );
  assert.deepEqual(
    settingsErrors({ ...base, backlogThresholdMs: BACKLOG_MIN_MS }),
    [],
  );
});

test("usage percent clamps to 0–100 and tolerates empty caps", () => {
  assert.equal(usagePercent(5, 10), 50);
  assert.equal(usagePercent(20, 10), 100);
  assert.equal(usagePercent(-1, 10), 0);
  assert.equal(usagePercent(3, 0), 0);
});
