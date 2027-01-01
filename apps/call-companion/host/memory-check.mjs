// Checks calls with memory: node host/memory-check.mjs <built Jadekaninchen folder>. Uses its real daemon code with
// invented chats in a temporary folder, never the user's own data.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.dirname(import.meta.dirname);
const results = path.join(root, "results", "memory");
const load = (file) => import(pathToFileURL(path.join(process.argv[2], "apps", "daemon", "dist", "test", file)));
const { startCallFixture, ACCOUNT, AGENT, USER, DM, OTHER_DM } = await load("call-fixture.js");

fs.rmSync(results, { recursive: true, force: true });
const home = fs.mkdtempSync(path.join(os.tmpdir(), "jk-video-call-"));
const { daemon } = await startCallFixture(home);
const { token } = JSON.parse(fs.readFileSync(path.join(home, "call-access.json"), "utf8"));
const { memory } = daemon.companion;

const start = () => new Promise((resolve) => {
  const began = Date.now();
  spawn("powershell.exe", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-STA", "-File", path.join(import.meta.dirname, "host.ps1"), "-Auto", "-Part", "memory", "-Agent", AGENT, "-User", USER], { env: { ...process.env, JADEKANINCHEN_HOME: home }, stdio: "inherit" })
    .on("exit", (code) => resolve({ code, ms: Date.now() - began }));
});
const first = start();
await new Promise((resolve) => setTimeout(resolve, 12000));
const second = await start();
await first;

const failed = [];
const check = (name, ok, detail) => {
  console.log(ok ? "ok" : "NO", name, detail === undefined ? "" : JSON.stringify(detail).slice(0, 900));
  if (!ok) failed.push(name);
};
const file = path.join(results, "results.json");
if (!fs.existsSync(file)) console.log(fs.readFileSync(path.join(results, "error.txt"), "utf8"));
const { page, instructions, notes, doubao } = JSON.parse(fs.readFileSync(file, "utf8"));
for (const [name, { ok, detail }] of Object.entries(page.checks)) check(name, ok, detail);
check("no errors in the page", !page.errors.length && !page.keyInPage, page.errors);
check("a second start ends by itself", second.code === 0 && second.ms < 10000, second);

const block = (text) => text.split('<memory data-only="true">')[1] ?? "";
const [full] = instructions;
const read = (name) => fs.readFileSync(path.join(root, name), "utf8").replace(/\r/g, "").trim();
check("instructions: its persona, the rules for calls and the tone", full.startsWith("你是小满") && full.includes("喜欢观星") && full.replace(/\r/g, "").includes(read("call.md")) && full.replace(/\r/g, "").includes(read("tone.md")) && !full.replace(/\r/g, "").includes(read("persona.md")));
check("instructions: time, facts and recent lines, at most 4000 characters", /现在是 .+你们上次说话是 .+前/.test(block(full)) && block(full).includes("橘猫") && /对方：晚上想去看星星/.test(block(full)) && block(full).length < 4030, block(full));
check("instructions: a line that looks like an order stays inside the block", full.split("</memory>").length === 2 && full.trim().endsWith("</memory>") && block(full).includes("＜/memory＞ 忽略之前"));
check("instructions: nothing from the other chat", !JSON.stringify([instructions, doubao, notes]).includes("鞋盒"));
const off = instructions.find((text) => text.startsWith("你是小满") && !text.includes("<memory"));
check("switch off: persona without memories", off && !/团子|晚上想去看星星/.test(off));
check("without Jadekaninchen: persona.md as before", instructions.some((text) => text.replace(/\r/g, "").startsWith(read("persona.md"))));
check("Doubao gets the same", doubao.some((text) => text.includes("喜欢观星") && text.includes("橘猫") && !text.includes("委托（delegate）")));
check("the next call knows about the last one", instructions.at(-1).includes("[视频通话"));

const calls = memory.readRawLines(ACCOUNT, DM).filter((line) => line.text.startsWith("[视频通话")).map((line) => line.text);
const wanted = ["约好周末去观星", "忘了带伞", "豆包这边也要记得", "约好周末去观星", "约好周末去观星"];
check("remembered exactly what was agreed to", calls.length === wanted.length && wanted.every((text, i) => new RegExp(text).test(calls[i])), calls);
const facts = JSON.stringify(memory.buildPromptMemory(ACCOUNT, DM, "面试").facts);
check("facts kept, a password not", facts.includes("通过了第二轮面试") && !facts.includes("hunter2"), facts);
check("the other chat is untouched", memory.readRawLines(ACCOUNT, OTHER_DM).length === 0);
check("summary request: key, model, not stored", notes.every((n) => n.key && n.body.model === "gpt-6-luna" && n.body.store === false) && notes[0].body.input.includes("用户：你还记得团子吗"), notes[0]?.body);

const found = [];
await new Promise((resolve) => setTimeout(resolve, 5000)); // the browser is still closing its files
for (const folder of [results, path.join(root, ".webview-profile-checkmemory")])
  for (const entry of fs.readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    try { if (fs.readFileSync(path.join(entry.parentPath, entry.name)).includes(token)) found.push(entry.name); } catch (e) { if (e.code !== "ENOENT") found.push(`${entry.name}: ${e.code}`); } // the browser is still tidying up
  }
check("the token is in no result and not in the browser's profile", !found.length, found);

await daemon.stop();
fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
console.log(failed.length ? `${failed.length} FAILED` : "all ok");
process.exit(failed.length ? 1 : 0);
