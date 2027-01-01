// The first seconds of a call, measured on the graphics card the window really uses. Runs with -Auto -Part start.
import { Arrivals } from "./arrivals.js";
import { check, click, counts, hangUp, microphoneTone, picture, set, shown, start, talking, tell, text, toService, until, wait } from "./checks.js";
import { KEEP } from "./first-words.js";
import { LEAD } from "./pcm.js";

const $ = (id) => document.getElementById(id);
const say = (...events) => tell("check-doubao", { say: events });
// Made up, for a server about 270 ms away: some pieces come 100 to 300 ms late, and those behind them too.
const LATE = [0, 0, 20, 130, 60, 0, 0, 250, 150, 40, 0, 0, 0, 180, 90, 0, 0, 0, 300, 200, 100, 0, 0, 30, 0];
let lastStart, mouth;

async function begin() {
  if (!$("choose").checkVisibility()) click("again");
  await wait(1500);
  await start();
  await wait(300);
}

async function once(name, doubao) {
  await begin();
  if (doubao) say({ type: "response.created" }, { type: "response.output_text.delta", delta: "真没想到，居然下雪了！" }, { seconds: 4 });
  await wait(4500);
  const { marks, frames, tasks, count } = lastStart();
  const longest = Math.max(0, ...frames.map((f) => f.ms));
  check(name + ": no picture stands still", talking() && longest < 150, { marks, count, longest, afterShown: frames.filter((f) => f.at + f.ms > marks.shown), frames, tasks });
  await hangUp();
}

async function gaps() {
  await begin();
  for (let i = 0; i < 4; i++) {
    say({ type: "response.created" }, { seconds: 2, late: [...LATE.slice(i * 3), ...LATE.slice(0, i * 3)] });
    await wait(2900);
  }
  await hangUp();
  click("copy");
  await wait(100);
  const line = [...$("lines").children].map((p) => p.textContent).find((l) => l.startsWith("有卡顿")) ?? "";
  return { broken: copied.match(/声音中途断开 .*/)[0], line, copied };
}

let copied = "";

/** Says something in the last second before a session that takes 2.5 s, without a greeting then. */
async function early(packets) {
  KEEP.packets = packets;
  if (!$("choose").checkVisibility()) click("again");
  await wait(600);
  const before = await counts();
  tell("check-doubao", { late: 2500, greets: 400 });
  click("start");
  await wait(1700);
  const told = text("early");
  const honest = !talking() && text("status") === "正在接通…";
  microphoneTone.gain.gain.value = 0.5;
  await wait(500);
  microphoneTone.gain.gain.value = 0;
  await until(talking, 5000);
  const listening = shown("phase") && text("phase");
  await wait(1500);
  const after = await counts();
  await hangUp();
  click("copy");
  await wait(100);
  return { loud: after.loud - before.loud, greeted: after.saw.filter((s) => s === "speech_text_buffer.commit").length - before.saw.filter((s) => s === "speech_text_buffer.commit").length, fastest: after.fastest, told, honest, listening, held: copied.match(/接通前说的话.*/)?.[0], steps: copied.match(/从点开始算.*/)?.[0] };
}

async function greeting() {
  if (!$("choose").checkVisibility()) click("again");
  await wait(600);
  tell("check-doubao", { late: 1000, greets: 300 });
  await start();
  const spoke = await until(() => text("caption").includes("我在呢") && !shown("phase"), 3000);
  await wait(400);
  await picture("greeting");
  const { marks } = lastStart();
  check("Doubao speaks first, as soon as it is seen", spoke && marks.heard - marks.shown < 700, { marks, caption: text("caption") });
  const loud = await until(() => mouth() > 0.3, 1500);
  say({ type: "conversation.item.input_audio_transcription.delta", delta: "等一下" });
  const cut = await until(() => mouth() < 0.05, 400);
  check("speaking over the greeting stops it", loud && cut && text("phase") === "正在听", { loud, cut, phase: text("phase") });
  say({ type: "response.created" });
  const thinks = await until(() => text("phase") === "正在想", 500);
  await picture("thinking");
  say({ type: "response.output_text.delta", delta: "好，你说。" }, { seconds: 1 });
  const answers = await until(() => mouth() > 0.3 && !shown("phase"), 1500);
  check("then it thinks and answers", thinks && answers && text("caption").endsWith("好，你说。"), { thinks, answers, caption: text("caption") });
  await hangUp();
}

async function greetingLive() {
  const before = toService.length;
  await start();
  const asked = await until(() => toService.slice(before).some((e) => e.type === "session.commentary.append" && /我在呢/.test(e.content)), 1500);
  check(`${$("type-volcano").checked ? "GPT-Live + Volcano" : "GPT-Live"} is asked to speak first`, asked && text("phase") === "正在听", text("phase"));
  await hangUp();
  click("again");
  await wait(300);
}

export async function checkStart(probes) {
  ({ lastStart, mouth } = probes);
  Object.defineProperty(navigator, "clipboard", { value: { writeText: async (value) => { copied = value; } } });
  const atOpening = [];
  new PerformanceObserver((list) => atOpening.push(...list.getEntries().map((e) => [Math.round(e.startTime), Math.round(e.duration)]))).observe({ type: "longtask", buffered: true });
  await until(() => shown("start"), 5000);
  $("character").querySelector("[value=astra]").click();
  await wait(2500);
  const gl = document.createElement("canvas").getContext("webgl2");
  check("opening the window", true, { card: gl.getParameter(gl.getExtension("WEBGL_debug_renderer_info").UNMASKED_RENDERER_WEBGL), size: [innerWidth, innerHeight, devicePixelRatio], tasks: atOpening });
  await set("type-volcano");
  await greetingLive();
  await set("type-openai");
  await greetingLive();
  await set("type-doubao");
  await greeting();
  tell("check-outside", { sounds: '{"wait":"off"}' }); // the microphone would open only after the waiting tone
  await wait(1500);
  const lost = await early(0);
  const kept = await early(75);
  check("words from just before the connection reach Doubao", lost.loud === 0 && kept.loud >= 20 && kept.greeted === 0 && lost.greeted === 1 && kept.fastest <= 14, { lost, kept });
  check("it is said that they are kept, and that it is not connected yet", kept.honest && kept.told.includes("留住") && kept.listening === "正在听", kept.held);
  click("again");
  await set("greet");
  tell("check-doubao", { late: 600 });
  await set("type-openai");
  await once("GPT-Live");
  await set("type-doubao");
  await once("Doubao", true);
  // Silence that is no break: between answers, after the last sound, after an interruption, and inside the sound itself.
  await begin();
  say({ type: "response.created" }, { seconds: 1 });
  await wait(1700);
  say({ type: "response.created" }, { seconds: 1 }, { type: "response.done" });
  await wait(1700);
  say({ type: "response.created" }, { seconds: 2 });
  await wait(500);
  say({ type: "response.canceled" });
  await wait(800);
  say({ type: "response.created" }, { type: "response.output_audio.delta", delta: new Uint8Array(48000).toBase64() }, { seconds: 1 });
  await wait(2400);
  await hangUp();
  click("copy");
  await wait(100);
  check("only silence inside an answer counts as a break", copied.includes("声音中途断开 0 次") && !$("lines").textContent.includes("声音断了") && !text("early"), copied.match(/声音中途断开.*|第 \d 段.*/g));
  const pieces = (...list) => list.map(([at, ms]) => ({ at, ms }));
  const causes = [Arrivals.cause(pieces([0, 200], [900, 200], [910, 200], [920, 200], [930, 200], [1300, 100]), 1), Arrivals.cause(pieces([0, 200], [900, 200], [1500, 200], [2100, 200]), 1), Arrivals.cause(pieces([0, 200], [900, 200]), 1)];
  check("a held-up line is told from slow making", causes.join() === "line,slow,", causes);
  const now = { ...LEAD };
  Object.assign(LEAD, { first: 0.05, most: 0.05 });
  const fixed = await gaps();
  Object.assign(LEAD, now);
  const adapting = await gaps();
  const count = (r) => Number(r.broken.match(/\d+/)[0]);
  check("an uneven line breaks the voice less often", count(fixed) >= 4 && count(adapting) <= count(fixed) / 3, { fixed: fixed.broken, adapting: adapting.broken, causes: fixed.copied.match(/断开之后.*/)?.[0] });
  check("the summary tells of it only if it was heard", fixed.line.includes("声音断了") && (count(adapting) > 0 || !adapting.line.includes("声音断了")), { fixed: fixed.line, adapting: adapting.line, copied: adapting.copied });
}
