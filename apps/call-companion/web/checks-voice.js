// Calls without pictures, with every kind of call. Runs with -Auto -Part voice. The services are stand-ins in the native
// window (host/RealtimeStandIn.cs), the keys are made up, and neither the real microphone nor the camera is opened.
import { ask, check, click, counts, far, faults, microphoneTone, picture, received, set, shown, tell, text, toService, until, wait, waiting } from "./checks.js";

const $ = (id) => document.getElementById(id);
const service = (data = {}) => ask("check-realtime", "realtime", data);
const inVoice = () => text("state").startsWith("语音通话中") && shown("incall");
const last = (who) => [...$("log").children].filter((p) => p.dataset.who === who).at(-1)?.textContent ?? "";
const HELLO = /^AI：.{2,8}，我在呢。$/;
const OWN = ["gemini", "grok", "qwen", "glm", "step"];

/** Whatever could bring a picture into the call is counted. */
function watch() {
  const seen = { microphone: 0, camera: 0, screen: 0 };
  const { mediaDevices } = navigator;
  const get = mediaDevices.getUserMedia.bind(mediaDevices);
  mediaDevices.getUserMedia = (wanted) => { seen[wanted.video ? "camera" : "microphone"]++; return get(wanted); };
  mediaDevices.getDisplayMedia = async () => { seen.screen++; throw new DOMException("not in this check", "NotAllowedError"); };
  return seen;
}

/** Until the call has begun or was refused. */
async function dial() {
  await until(() => shown("start") && !$("start").disabled, 5000);
  click("start");
  await until(() => inVoice() || shown("start"), 15000);
}

async function hangUp() {
  click("hangup");
  await until(() => shown("summary"), 7000);
}

export async function checkVoice({ wave }) {
  const seen = watch();
  await until(() => shown("start"), 5000);
  check("begins with video calls, as before", $("mode-video").checked && text("start") === "开始通话" && shown("face-row") && OWN.every((id) => !shown(`key-${id}`)));
  click("mode-voice");
  const { places, title } = await service();
  check("the window follows", title.includes("语音通话"), title);
  check("a key only goes to Aliyun", JSON.stringify(places) === JSON.stringify(["llm-check1.cn-beijing.maas.aliyuncs.com", "llm-check1.ap-southeast-1.maas.aliyuncs.com", null, null, null, null]), places);
  check("the services for voice calls are offered now", text("start") === "开始语音通话" && !shown("face-row") && OWN.every((id) => shown(`key-${id}`)));
  await picture("voice-chooser");

  // GPT-Live
  await dial();
  check("GPT-Live connects", inVoice(), text("state") + text("problem"));
  await wait(500);
  const { offers } = await service();
  check("the offer has no video, and no transceiver either", offers.at(-1) === false && !far.getTransceivers().some((t) => t.receiver.track.kind === "video"), offers);
  check("nothing about pictures can be reached", ["camera", "share", "desktop", "preview"].every((id) => !shown(id)) && ["mute", "captions", "hangup"].every((id) => shown(id)));
  for (const id of ["camera", "share", "desktop"]) $(id).click(); // even if somebody gets at them
  check("the character isn't drawn", getComputedStyle($("stage")).opacity === "0");
  far.voice.gain.value = 0.3;
  const loud = await until(() => wave.level > 0.02, 3000);
  await picture("voice-call");
  far.voice.gain.value = 0;
  check("the wave follows the voice", loud && (await until(() => wave.level < 0.02, 3000)) && shown("wave"));
  click("mute");
  const track = microphoneTone.stream.getAudioTracks()[0];
  check("mute", (await until(() => !track.enabled, 1000)) && $("mute").ariaPressed === "true");
  click("mute");
  const calls = (await counts()).openai;
  click("start");
  await wait(300);
  check("a second start during a call does nothing", (await counts()).openai === calls);
  track.dispatchEvent(new Event("ended"));
  check("an unplugged microphone is said", /麦克风断开了/.test(text("notice")) && inVoice(), text("notice"));
  await hangUp();
  check("ends, and lets go of everything", text("ended") === "通话结束：已挂断" && track.readyState === "ended" && text("s-type") === "语音通话 · GPT-Live + OpenAI 声音" && !(await service()).inCall, text("s-type"));
  click("again");

  // GPT-Live with Volcano's voice, then Doubao alone
  await set("type-volcano");
  await dial();
  check("GPT-Live with Volcano's voice", inVoice(), text("problem"));
  await hangUp();
  check("without video there, too", (await service()).offers.at(-1) === false);
  click("again");
  await set("type-doubao");
  await dial();
  check("Doubao", inVoice(), text("problem"));
  await wait(700);
  const doubao = await counts();
  check("Doubao gets sound and no picture", doubao.sounds > 10 && doubao.pictures === 0, [doubao.sounds, doubao.pictures]);
  await hangUp();
  click("again");

  // Qwen without its workspace
  await set("type-qwen");
  await wait(300);
  check("Qwen asks for the workspace", $("start").disabled && /业务空间/.test(text("key-qwen")), text("key-qwen"));
  $("workspace").value = "llm-x.evil.com";
  $("workspace").dispatchEvent(new Event("change"));
  await wait(400);
  check("and refuses a strange address", $("start").disabled);
  $("workspace").value = "llm-check";
  $("workspace").dispatchEvent(new Event("change"));
  check("and is ready with it", await until(() => !$("start").disabled, 3000), text("key-qwen"));

  for (const id of OWN) await checkService(id, wave);
  await checkProblems();

  // Back to pictures
  click("mode-video");
  await wait(300);
  check("video calls still have their own type", $("type-openai").checked && !shown("key-gemini"));
  click("start");
  await until(() => shown("incall") && text("state").startsWith("通话中"), 20000);
  check("a video call has video again", (await service()).offers.at(-1) === true && ["camera", "share", "desktop"].every((id) => shown(id)), text("problem"));
  await hangUp();
  check("no camera or screen in any voice call", seen.camera === 0 && seen.screen === 0, seen);
  check("no key in the page", !received.some((m) => /made-up/.test(m)));
}

async function checkService(id, wave) {
  const named = (what) => `${id}: ${what}`;
  if (!$("greet").checked) await set("greet"); // on
  await set(`type-${id}`);
  await dial();
  check(named("connects"), inVoice(), text("state") + text("problem"));
  if (!inVoice()) return;
  check(named("greets first, with its own words"), await until(() => HELLO.test(last("AI")), 4000), last("AI"));
  check(named("is heard"), await until(() => wave.level > 0.02, 3000));
  await until(() => wave.level < 0.01, 4000);
  microphoneTone.gain.gain.value = 0.3;
  await wait(600);
  let { last: far } = await service();
  check(named("gets the key and the sound of the microphone"), far.id === id && far.key && far.loud > 10, [far.key, far.sounds, far.loud]);
  check(named("sound at the right rate"), Math.abs(far.bytes / far.sounds - (id === "step" ? 960 : 640)) < 1, far.bytes / far.sounds);
  check(named("gets who it is"), far.setup.length > 200 && !/video|image/i.test(far.setup.replace(/"(instructions|text)":"(\\.|[^"\\])*"/g, "")), far.setup.slice(-400));
  microphoneTone.gain.gain.value = 0;
  await service({ understands: "今天好累啊" });
  await service({ answer: "那就早点休息。", seconds: 4 });
  check(named("captions of both"), await until(() => last("我").endsWith("今天好累啊") && last("AI").endsWith("那就早点休息。"), 3000), [last("我"), last("AI")]);
  await until(() => wave.level > 0.02, 2000);
  await service({ starts: false });
  check(named("stops when the user talks"), await until(() => wave.level < 0.01, 700));
  if (id !== "gemini") {
    await service({ starts: true });
    await wait(500);
    far = (await service()).last;
    check(named("what is left of a cut answer isn't heard or shown"), wave.level < 0.01 && !$("log").textContent.includes("不该出现"));
    check(named("told to stop only where needed"), far.cancels === (["qwen", "step"].includes(id) ? 1 : 0), far.cancels);
  }
  click("mute");
  await wait(300);
  const before = (await service()).last;
  microphoneTone.gain.gain.value = 0.3;
  await wait(600);
  far = (await service()).last;
  check(named("muted: only silence arrives"), far.sounds > before.sounds + 2 && far.loud === before.loud, [before.sounds, far.sounds, before.loud, far.loud]);
  microphoneTone.gain.gain.value = 0;
  click("mute");
  await service({ complain: true });
  check(named("says what went wrong, without the key"), (await until(() => /check|时限/.test(text("notice")), 2000)) && !/made-up/.test(text("notice")) && inVoice(), text("notice"));
  if (id === "gemini") await picture("voice-gemini");
  await hangUp();
  await wait(300);
  const end = await service();
  check(named("the connection is closed"), end.last.closed === "NormalClosure" && !end.open && !end.inCall && text("ended") === "通话结束：已挂断", end.last.closed);
  click("again");
}

async function checkProblems() {
  await set("type-grok");
  await service({ refuse: 401 });
  await dial();
  check("a refused key is said", /HTTP 401/.test(text("problem")) && text("key-used").includes("Key 1") && !/made-up/.test(text("problem")), text("problem"));
  await service({ refuse: 429 });
  await dial();
  check("no credit left is said", /额度/.test(text("problem")), text("problem"));
  await set("type-gemini");
  await service({ refuseSession: true });
  await dial();
  check("a key refused later is said, too", /Key 无效/.test(text("problem")) && shown("key-swap"), text("problem"));
  await set("type-glm");
  await service({ refuseSession: true });
  await dial();
  check("a refused session is said without the key", /invalid_api_key/.test(text("problem")) && !/made-up/.test(text("problem")), text("problem"));
  await dial();
  check("and the next try works", inVoice(), text("problem"));
  await service({ drop: true });
  check("a lost connection ends the call", (await until(() => shown("summary"), 5000)) && /连接中断/.test(text("ended")) && !(await service()).inCall, text("ended"));
  click("again");
  // Without a microphone
  faults.microphone = new DOMException("no", "NotAllowedError");
  await dial();
  faults.microphone = null;
  check("no permission for the microphone is said", /没有麦克风权限/.test(text("problem")) && !(await service()).inCall, text("problem"));
}
