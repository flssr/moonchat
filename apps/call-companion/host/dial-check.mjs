// Checks calls that Mondchat or Jadekaninchen ask for: node host/dial-check.mjs <built Jadekaninchen folder>. Uses its
// real daemon code with invented chats in a temporary folder, never the user's own data or settings.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.dirname(import.meta.dirname);
const results = path.join(root, "results", "dial");
const { startCallFixture, AGENT, USER } = await import(pathToFileURL(path.join(process.argv[2], "apps", "daemon", "dist", "test", "call-fixture.js")));
fs.rmSync(results, { recursive: true, force: true });
fs.mkdirSync(results, { recursive: true });
const home = fs.mkdtempSync(path.join(os.tmpdir(), "jk-video-call-"));
const { daemon } = await startCallFixture(home);

const failed = [];
let count = 0;
const check = (name, ok, detail) => {
  count++;
  console.log(ok ? "ok" : "NO", name, detail === undefined ? "" : JSON.stringify(detail).slice(0, 600));
  if (!ok) failed.push(name);
};
const host = (args, input) => new Promise((resolve) => {
  const child = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-STA", "-File", path.join(import.meta.dirname, "host.ps1"), "-Auto", "-Part", "dial", "-Agent", AGENT, ...args], { env: { ...process.env, JADEKANINCHEN_HOME: home }, stdio: ["pipe", "pipe", "inherit"] });
  const parts = [];
  child.stdout.on("data", (data) => parts.push(data));
  child.on("exit", (code) => resolve({ code, text: Buffer.concat(parts).toString("utf8") }));
  child.stdin.end(input ?? "");
});

// The start options, as Jadekaninchen uses them
const state = JSON.parse((await host(["-Query"])).text);
check("-Query: characters with pictures, voices and settings", state.characters.length === 9 && state.characters.every((c) => fs.existsSync(c.portrait)) && state.characters[0].name === "Claude 娘" && state.voices.length === 3 && state.volcanoVoices.length > 20 && state.settings.speaker === "openai", state.settings);
check("-Query: names of keys only", JSON.stringify(Object.keys(state.keys)) === '["openai","speech","doubao","gemini","grok","qwen","glm","step"]' && Object.values(state.keys).every((k) => !k.list.length && k.chosen === ""), state.keys);
const saved = await host(["-Save"], JSON.stringify({ settings: { style: "慢慢说", speaker: "nonsense", character: "own-000000000000", voice: "gone", apiKey: "x" }, keys: { doubao: "nope", other: "1" } }));
const after = JSON.parse(saved.text).settings;
check("-Save: takes what is valid, falls back otherwise", after.style === "慢慢说" && after.speaker === "openai" && after.character === "claude" && after.voice === "marin" && !("apiKey" in after), after);
const second = JSON.parse((await host(["-Save"], JSON.stringify({ settings: { greet: false } }))).text).settings;
check("-Save: leaves the rest as it is", second.style === "慢慢说" && second.greet === false && JSON.parse(fs.readFileSync(path.join(results, "settings-check.json"), "utf8")).greet === false);
// Pixel and full volume, as left by Mondchat's own settings: see its test/sound_settings_test.dart.
fs.writeFileSync(path.join(results, "sounds.json"), process.env.MONDCHAT_SOUNDS ? fs.readFileSync(process.env.MONDCHAT_SOUNDS) : '{"ring":"pixel","wait":"pixel","volume":100}');
const broken = await host(["-Save"], "not json");
check("-Save: nonsense changes nothing", broken.code !== 0 && broken.text === "" && JSON.parse(fs.readFileSync(path.join(results, "settings-check.json"), "utf8")).style === "慢慢说", broken.code);

// A window that hangs: it holds the name of the call window and never answers.
const stuckScript = path.join(home, "host.ps1");
fs.writeFileSync(stuckScript, `$e = New-Object Threading.EventWaitHandle $false, 'AutoReset', 'Local\\Mondchat-video-call-check-${AGENT}'; [Console]::Out.WriteLine('holds'); Start-Sleep 120`);
const stuck = spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", stuckScript, "-Auto", "-Part", "dial", "-Agent", AGENT], { stdio: ["ignore", "pipe", "inherit"] });
let stuckEnded = false;
stuck.on("exit", () => { stuckEnded = true; });
await new Promise((resolve) => stuck.stdout.once("data", resolve));

const window = host(["-User", USER]);
await window;
check("a new start replaces a window that hangs", stuckEnded);
if (!stuckEnded) stuck.kill();
const file = path.join(results, "results.json");
if (fs.existsSync(file)) {
  const { page } = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const [name, { ok, detail }] of Object.entries(page.checks)) check(name, ok, detail);
  check("no errors in the page", !page.errors.length && !page.keyInPage, page.errors);
} else check("results", false, fs.readFileSync(path.join(results, "error.txt"), "utf8"));
await daemon.stop();
fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
console.log(failed.length ? `FAILED ${failed.length} of ${count}: ${failed.join("; ")}` : `all ${count} ok`);
process.exit(failed.length ? 1 : 0);
