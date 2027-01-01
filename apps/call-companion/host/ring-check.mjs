// Checks that an AI can call the user: node host/ring-check.mjs <built Jadekaninchen folder>. Its real daemon code opens
// the ring window, as in the installed program, with invented chats in a temporary folder.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = path.dirname(import.meta.dirname);
const results = path.join(root, "results", "ring");
const load = (...file) => import(pathToFileURL(path.join(process.argv[2], "apps", "daemon", "dist", ...file)));
const { startCallFixture, ACCOUNT, AGENT, USER, DM, OTHER_USER } = await load("test", "call-fixture.js");
const { CallProgram } = await load("calls", "call-program.js");
fs.rmSync(results, { recursive: true, force: true });
fs.mkdirSync(results, { recursive: true });
const home = fs.mkdtempSync(path.join(os.tmpdir(), "jk-video-call-"));
process.env.JADEKANINCHEN_HOME = home; // for the call window

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (test, ms) => { for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await test()) return true; return false; };
const failed = [];
let count = 0;
const check = (name, ok, detail) => {
  count++;
  console.log(ok ? "ok" : "NO", name, detail === undefined ? "" : JSON.stringify(detail).slice(0, 700));
  if (!ok) failed.push(name);
};

let next = {}; // what the ring window does by itself
let last;
class Program extends CallProgram {
  async query(agent) { const found = await super.query(agent); this.found = found; return { ...found, ready: true }; } // there are no keys in a check
  ring(agent, user, request) { return (last = super.ring(agent, user, { ...request, ...next })); }
}
const program = new Program(path.join(import.meta.dirname, "host.ps1"), ["-Auto", "-Part", "ring"]);
const turns = [], answers = [];
const { daemon, url, controlToken, events } = await startCallFixture(home, {
  callProgram: program,
  onTurn: async ({ tools, context }) => {
    turns.push(context);
    if (tools.call) answers.push(await tools.call("想听听你面试的结果"));
  },
});
daemon.calls.followUpEveryMs = 50;
daemon.calls.configure(ACCOUNT, { enabled: true });
daemon.calls.prepare(ACCOUNT);
check("the program tells the portrait, and that keys are missing", (await until(() => program.found, 20000)) && fs.existsSync(program.found.portrait) && program.found.ready === false, program.found);
await until(() => daemon.calls.describe(ACCOUNT).owner === USER, 3000);

let seq = 50;
const say = (text, sender = USER) => events().onMessage({ messageId: `r${++seq}`, conversationId: "c1", convSeq: String(seq), senderId: sender, clientMessageId: null, text, sentAt: new Date().toISOString(), unreadDelta: 1, conversationType: "dm", conversationRef: sender, replyTo: null });
const lines = () => daemon.companion.memory.readRawLines(ACCOUNT, DM).map((l) => l.text);
const looks = (shot) => fs.readFileSync(path.join(results, `${shot}.txt`), "utf8");
const sound = (shot) => fs.readFileSync(path.join(results, `${shot}-sound.txt`), "utf8"); // what played, for how many ms
const good = "visible not-active in-front lower-right";

async function ringOnce(shot, press, { ms = 15000, after = 700, pretend } = {}) {
  next = { check: { press, after, shot, ms }, pretend };
  const before = answers.length;
  last = null;
  say("给我打电话");
  await until(() => answers.length > before, 15000);
  const result = await last.result;
  await wait(400);
  return { answer: answers.at(-1), result };
}

say("给我打电话", OTHER_USER);
await until(() => turns.length > 0, 5000);
await wait(500);
check("somebody else can't make it ring", !last && !answers.length);

const refused = await ringOnce("refused", "不接");
check("refused: the window was visible, in front at the lower right, and took no focus", refused.answer.ringing && refused.result === "declined" && looks("refused") === good, [refused, looks("refused")]);
check("refused: the AI is told once, kindly", /对方不想接/.test(lines().find((l) => l.startsWith("[来电"))) && turns.length === 3 && turns[2].isProactive, [turns.length, lines().at(-1)]);
check("it rings, and stops with the answer", /^bounce-ring \d{2,4}$/.test(sound("refused")), sound("refused"));
const soundsFile = path.join(results, "sounds.json");
// As left by Mondchat's own settings: see its test/sound_settings_test.dart.
fs.writeFileSync(soundsFile, process.env.MONDCHAT_SOUNDS ? fs.readFileSync(process.env.MONDCHAT_SOUNDS) : '{"ring":"pixel","wait":"pixel","volume":100}');
const closed = await ringOnce("shut", "close");
check("in the style chosen in Mondchat since the last ring", /^pixel-ring \d{2,4}$/.test(sound("shut")), sound("shut"));
check("closing the window is a refusal", closed.result === "declined", closed.result);
fs.writeFileSync(soundsFile, '{"ring":"pix');
const long = await ringOnce("long", "不接", { after: 9500 }); // longer than any of the files
check("over and over, in the usual style when the file is damaged", long.result === "declined" && sound("long").startsWith("bounce-ring ") && +sound("long").split(" ")[1] > 9000, [long, sound("long")]);
fs.writeFileSync(soundsFile, '{"ring":"off"}');
const missed = await ringOnce("missed", "nothing", { ms: 1500 });
fs.rmSync(soundsFile);
check("turned off: silent", sound("missed") === "silent", sound("missed"));
check("not answered: it stops by itself", missed.result === "missed", missed.result);
const busy = await ringOnce("busy", "接听", { pretend: "full-screen" });
check("in full screen it doesn't show", busy.answer.ringing === false && busy.result === "full-screen" && !fs.existsSync(path.join(results, "busy.txt")), busy);

next = { check: { press: "接听", after: 700, shot: "test", ms: 15000 } };
const test = await (await fetch(`${url}/api/accounts/${ACCOUNT}/calls/test`, { method: "POST", headers: { "x-jk-token": controlToken } })).json();
const tested = await last.result;
check("the test from the settings rings, and answering it calls nobody", test.result === "ringing" && tested === "answered" && looks("test") === good && !fs.readdirSync(results).some((f) => f.startsWith("opening")), [test, tested]);
check("nothing was connected before an answer", !fs.existsSync(path.join(results, "results.json")) && !fs.existsSync(path.join(results, "error.txt")));

const answered = await ringOnce("answer", "接听");
check("answered", answered.answer.ringing && answered.result === "answered" && lines().at(-1).endsWith("对方接了"), answered);
let during = null;
for (let i = 0; i < 12 && !during; i++) {
  await wait(2500);
  if (fs.existsSync(path.join(results, "closed.txt"))) break;
  const ring = program.ring.call(program, AGENT, USER, { name: "x", portrait: "", reason: "x", test: true, ...(next = { check: { press: "close", after: 100, shot: "during", ms: 3000 } }) });
  if ((await ring.result) === "in-call") during = true;
}
check("doesn't ring during a call", during);
check("the call window ends by itself", await until(() => fs.existsSync(path.join(results, "closed.txt")), 60000));
await wait(1500);
const file = path.join(results, "results.json");
if (fs.existsSync(file)) {
  const { page, instructions, inCall } = JSON.parse(fs.readFileSync(file, "utf8"));
  for (const [name, { ok, detail }] of Object.entries(page.checks)) check(name, ok, detail);
  check("no errors in the page", !page.errors.length && !page.keyInPage, page.errors);
  check("the instructions say that it called, and why, only for that call", /是你主动打给对方的.*面试的结果/.test(instructions[0]) && !/主动打给对方/.test(instructions.at(-1)), instructions.length);
  const calls = lines().filter((l) => l.startsWith("[视频通话 "));
  check("closed in the middle of a call: remembered all the same", inCall && calls.length === 2, calls);
} else check("results", false, fs.existsSync(path.join(results, "error.txt")) ? fs.readFileSync(path.join(results, "error.txt"), "utf8") : "none");

const never = await ringOnce("never", "今天别再打");
const after = turns.length;
say("给我打电话");
await until(() => turns.length > after + 1, 3000);
check("no more today: not even when asked", never.result === "none-today" && answers.at(-1).ringing === false && /no more calls today/.test(answers.at(-1).message), answers.at(-1));

await daemon.stop();
fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
console.log(failed.length ? `FAILED ${failed.length} of ${count}: ${failed.join("; ")}` : `all ${count} ok`);
process.exit(failed.length ? 1 : 0);
