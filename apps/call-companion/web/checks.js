// Unattended run with made-up keys against local stand-ins. GPT-Live is a second peer in this page, while the SDP still
// travels through the native host and a local HTTP server. Volcano speech and Doubao are local WebSocket servers in the
// host (VolcanoStandIn.cs, DoubaoStandIn.cs). Everything is done through the page's own controls.
import { exchangeSdp } from "./host.js";
import { moodOf, toneOf } from "./expressions.js";
import { CHARACTERS } from "./characters.js";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const $ = (id) => document.getElementById(id);
const text = (id) => $(id).textContent;
const click = (id) => $(id).click();
const tell = (type, data) => window.chrome.webview.postMessage({ type, ...data });
const received = [];
const toService = [];
const results = { checks: {}, errors: [] };
const check = (name, ok, detail) => { results.checks[name] = { ok: Boolean(ok), detail }; };
let mouth, openaiHeard, drawing, pose, player, current, face, waiting;
let far = null;
let farAudio = null;
let farVideoTrack = null;
let answering = Promise.resolve(); // the stand-in for GPT-Live answers after this
let mute = false; // GPT-Live doesn't start the session
let unreachable = false; // its answer arrives, but nobody is there
let onConnected = null;
let link = null; // how the last connection went, to explain a failure
let microphoneTone = null;
let microphoneTrack = null;
let cameraTrack = null;
window.chrome.webview.addEventListener("message", ({ data }) => received.push(JSON.stringify(data)));

function tone(hz) {
  const context = new AudioContext();
  const source = context.createOscillator();
  source.type = "sawtooth";
  source.frequency.value = hz;
  const gain = context.createGain();
  gain.gain.value = 0;
  const out = context.createMediaStreamDestination();
  source.connect(gain).connect(out);
  source.start();
  return { gain, stream: out.stream, context };
}

/** For the test of Volcano's voice. */
export const faster = 5;

/** What goes wrong next, for checks-voice.js. */
export const faults = { microphone: null };

export async function microphone() {
  if (faults.microphone) throw faults.microphone;
  microphoneTone?.context.close(); // too many open ones, and new ones stay silent
  microphoneTone = tone(180);
  [microphoneTrack] = microphoneTone.stream.getAudioTracks();
  return microphoneTone.stream;
}

// A drawing that moves: the unattended check never turns on the real camera.
export async function camera() {
  const canvas = Object.assign(document.createElement("canvas"), { width: 1280, height: 960 });
  const context = canvas.getContext("2d");
  let step = 0;
  const timer = setInterval(() => {
    if (cameraTrack?.readyState === "ended") return clearInterval(timer);
    context.fillStyle = "#8fa9a0";
    context.fillRect(0, 0, 1280, 960);
    context.fillStyle = "#f2d7b6";
    context.beginPath();
    context.arc(500 + (step++ % 20) * 10, 480, 220, 0, 7);
    context.fill();
  }, 50);
  const stream = canvas.captureStream(20);
  [cameraTrack] = stream.getVideoTracks();
  return stream;
}

export async function exchange(sdp, near, withoutVideo) {
  far = new RTCPeerConnection();
  far.ontrack = (e) => { if (e.track.kind === "video") farVideoTrack = e.track; };
  link = { near, far };
  far.ondatachannel = ({ channel }) => {
    const send = (event) => channel.send(JSON.stringify(event));
    channel.onopen = () => {
      if (mute) return;
      send({ type: "session.started", session: { id: "live_test" } });
      onConnected?.();
    };
    channel.onmessage = ({ data }) => {
      const event = JSON.parse(data);
      received.push(`to service: ${event.type}`);
      toService.push(event);
      if (event.type === "session.close") send({ type: "session.closed", reason: "close_requested", usage: { seconds: 7 } });
    };
    far.send = send;
  };
  // Without the page's addresses this peer waits to be contacted, like OpenAI. Otherwise one whose call the
  // host refuses still starts a handshake, and the next one can get stuck on it.
  await far.setRemoteDescription({ type: "offer", sdp: sdp.replace(/a=candidate.*\r\n/g, "") });
  farAudio?.context.close();
  farAudio = tone(220);
  far.voice = farAudio.gain;
  far.addTrack(farAudio.stream.getAudioTracks()[0], farAudio.stream);
  await far.setLocalDescription();
  while (far.iceGatheringState !== "complete") await wait(20);
  tell("mock-answer", { sdp: null });
  const answer = exchangeSdp(sdp, near, withoutVideo);
  await answering;
  tell("mock-answer", { sdp: far.localDescription.sdp });
  if (unreachable) far.close();
  return answer;
}

async function until(done, ms) {
  const start = performance.now();
  while (!(await done())) {
    if (performance.now() - start > ms) return false;
    await wait(20);
  }
  return true;
}

async function ask(type, answer, data) {
  let found = null;
  const listener = ({ data: message }) => { if (message.type === answer) found = message; };
  window.chrome.webview.addEventListener("message", listener);
  tell(type, data);
  await until(() => found, 10000);
  window.chrome.webview.removeEventListener("message", listener);
  return found;
}
const counts = () => ask("check-counts", "counts");
const picture = (name) => ask("check-picture", "pictured", { name });

/** Changes a control like a user would and waits until the host has saved it. */
async function set(id, value) {
  const before = received.length;
  if (value === undefined) click(id);
  else {
    $(id).value = value;
    $(id).dispatchEvent(new Event("change"));
  }
  await until(() => received.slice(before).some((m) => m.includes('"type":"state"')), 2000);
}

const talking = () => text("state").startsWith("通话中") && !$("incall").hidden;

/** Presses 开始通话 and waits until the call is connected or refused. The stand-in for OpenAI answers with these statuses in turn. */
/** Waits until it is saved: the next setting is sent together with the ones the host has told. */
async function followTone(on) {
  await wait(200);
  if ($("follow-tone").checked !== on) click("follow-tone");
  await wait(200);
}

async function start(...statuses) {
  if ($("choose").hidden) click("again");
  if (statuses.length) tell("check-statuses", { statuses });
  click("start");
  await until(() => talking() || text("problem"), 25000);
}

async function hangUp() {
  click("hangup");
  await until(() => !$("summary").hidden, 6000);
  await wait(300);
}

const shown = (id) => $(id).checkVisibility();

async function checkChooser() {
  const all = ["voice", "design", "rvc", "volcano-voice", "volcano-id", "eagerness", "pace", "follow-tone", "style", "set-openai", "set-speech", "set-doubao"];
  const visible = () => all.filter(shown).join(" ");
  await until(() => [...$("character").querySelectorAll("img")].every((f) => f.naturalWidth), 3000);
  check("GPT-Live with its own voice by default", $("type-openai").checked && $("start").disabled === false);
  check("settings for GPT-Live", visible() === "voice design rvc eagerness pace follow-tone style set-openai" && $("follow-tone").checked, visible());
  await picture("chooser");
  click("credits-open");
  const names = [...$("credits-list").querySelectorAll("h3")].map((h) => h.textContent);
  const links = [...$("credits-list").querySelectorAll("a")].map((a) => a.href);
  const deepseek = text("credits-list");
  check("credits for every character", $("credits").open && names.length === 9 && links.includes("https://creativecommons.org/licenses/by-nc-sa/4.0/") && deepseek.includes("上善无形"), names);
  await picture("credits");
  const link = $("credits-list").querySelector("a[href*=cnmodels]");
  link.id = "credit-link";
  const opened = await ask("user-click", "opened", { id: "credit-link" });
  check("a credit opens in the browser", opened?.address === "https://github.com/Sonata1015/aigirls-live2d-cnmodels", opened);
  click("credits-close");
  await set("type-volcano");
  check("settings for GPT-Live + Volcano", visible() === "volcano-voice eagerness follow-tone style set-openai set-speech", visible());
  await set("type-doubao");
  check("settings for Doubao", visible() === "volcano-voice pace follow-tone style set-doubao", visible());
  await picture("chooser-doubao");
  const list = [...$("volcano-voice").options];
  check("Volcano voices by name", list.length === 93 && list[0].text.startsWith("Vivi") && list.at(-1).value === "cloned" && $("volcano-voice").selectedIndex === 0, { count: list.length });
  await set("type-openai");
}

const linkState = () => ({ near: link.near.iceConnectionState + " " + link.near.connectionState, far: link.far.iceConnectionState + " " + link.far.connectionState });

async function checkVoices() {
  const states = [];
  const watching = setInterval(() => link && states.push(JSON.stringify(linkState())), 500);
  await start(400, 201); // with the designed voice
  await wait(1000);
  clearInterval(watching);
  click("camera");
  await wait(200);
  const shareOff = $("desktop").disabled && $("share").disabled;
  check("falls back to 1.1 without video", talking() && shareOff && shown("notice"), { state: text("state"), shareOff, link: [...new Set(states)] });
  const before = $("type-doubao").checked;
  tell("save-settings", { settings: { speaker: "doubao" } });
  await wait(200);
  check("type can't change during a call", !shown("choose") && !before && !$("type-doubao").checked && $("type-openai").checked);
  await hangUp();
  check("camera is off after a call", cameraTrack.readyState === "ended");
  await start(400, 400);
  check("not connected: back on the first page", shown("pick") && !characterSeen());
  check("both models refuse", /gpt-live-1\.2：.*400.*gpt-live-1\.1：.*400/.test(text("problem")) && shown("choose"), text("problem"));
  await start(401);
  check("401 without its text", text("problem") === "没有接通：API Key 无效（401）", text("problem"));
  await set("voice", "marin");
  await start(400);
  check("built-in voice doesn't fall back", text("problem").includes("400") && !text("problem").includes("1.1"), text("problem"));
  await set("voice", "bailin");
  await set("eagerness", "low");
  await set("pace", "fast");
  await set("style", "轻声细语，带一点笑意。");
  await start(400);
  check("Bailin doesn't fall back", text("problem").includes("400") && !text("problem").includes("1.1"), text("problem"));
  await set("voice", "voice_check");
}

async function framesSeen() {
  let frames = 0;
  for (const s of (await far.getStats()).values()) if (s.type === "inbound-rtp" && s.kind === "video") frames += s.framesDecoded ?? 0;
  return frames;
}

// Shares the check's own second window (picked by title), never the rest of the desktop.
async function checkDesktop() {
  check("H.264 offered", /H264\/90000/.test(far.remoteDescription.sdp));
  const before = await framesSeen();
  tell("user-click", { id: "desktop" });
  await until(async () => (await framesSeen()) >= before + 3, 10000);
  const during = await framesSeen();
  check("desktop reaches the AI", during >= before + 3 && text("sending") === "正在发给 OpenAI：麦克风声音、桌面画面" && $("sending").className.includes("picture"), { before, during, sending: text("sending"), log: text("log") });
  click("desktop");
  await wait(1000);
  const stopped = await framesSeen();
  await wait(1500);
  const later = await framesSeen();
  check("desktop stops", later === stopped && text("sending") === "正在发给 OpenAI：麦克风声音", { stopped, later, sending: text("sending") });
}

// The character is drawn small while the size changes, and sharp again after.
async function checkResize() {
  const stage = $("stage");
  const drawnAt = (ratio) => stage.width === Math.round(stage.clientWidth * ratio) && stage.height === Math.round(stage.clientHeight * ratio);
  const sharp = () => drawnAt(devicePixelRatio);
  const frame = () => new Promise(requestAnimationFrame);
  await wait(400); // the picture before this resized the page too
  const before = [stage.width, stage.height];
  const start = sharp();
  const half = [];
  for (let i = 0; i < 6; i++) {
    await ask("check-resize", "resized", { width: 1500 + i * 60, height: 1000 + i * 40 });
    await wait(40);
    await frame();
    half.push(drawnAt(devicePixelRatio / 2));
  }
  await wait(400);
  const after = [stage.width, stage.height];
  check("resizing: small while it lasts, sharp after", start && half.every(Boolean) && sharp() && after[0] > before[0], { start, before, half, after });
}

const opacity = (id) => Number(getComputedStyle($(id)).opacity);
const characterSeen = () => opacity("stage") > 0;
const portraitSeen = (status, name = "Claude 娘") => shown("still") && opacity("still") === 1 && $("portrait").querySelector("img").naturalWidth > 0 && text("name") === name && text("status") === status;
let characterReady = Promise.resolve();
/** Called by the page before it loads a character. */
export const beforeCharacter = () => characterReady;
const gate = () => {
  let open;
  const closed = new Promise((resolve, reject) => { open = resolve; });
  return { closed, open };
};
/** Another character first, so that Claude has to be loaded again. */
const choose = (id) => $("character").querySelector(`[value=${id}]`).click();

// What the user sees until the call has begun, first with everything slow.
async function checkCalling() {
  const faces = [...$("character").querySelectorAll("img")];
  await until(() => faces.every((f) => f.naturalWidth), 2000);
  const began = performance.now();
  await until(() => !drawing(), 2000); // the refused calls before this one end with a fade, too
  const settled = Math.round(performance.now() - began);
  check("chooser: nine still portraits, no live character", faces.length === 9 && faces.every((f) => f.naturalWidth === 448) && shown("pick") && !characterSeen() && !drawing(), { widths: faces.map((f) => f.naturalWidth), pick: $("pick").outerHTML.slice(0, 60) + shown("choose"), seen: characterSeen(), drawing: drawing(), settled });

  // Cancelled before OpenAI has answered, then before the page is connected.
  for (const [name, waiting] of [["before the answer", 0], ["before the connection", 1], ["before the session", 2]]) {
    const answer = gate();
    if (waiting === 0) answering = answer.closed;
    if (waiting === 1) unreachable = true;
    if (waiting === 2) mute = true;
    click("start");
    await until(() => shown("cancel"), 1000);
    const calling = (await until(() => portraitSeen("正在接通…"), 1000)) && shown("cancel") && !shown("bar") && !shown("choose") && text("kind") === "GPT-Live + OpenAI 声音";
    if (!waiting) await picture("calling");
    await wait(waiting ? 1200 : 200);
    click("cancel");
    await wait(100);
    const back = shown("choose") && !text("problem") && microphoneTrack.readyState === "ended";
    answer.open();
    answering = Promise.resolve();
    mute = unreachable = false;
    await wait(600);
    check(`cancelled ${name}`, calling && back && !characterSeen() && !drawing(), { calling, back, drawing: drawing() });
  }

  // Connected first, then the character: neither is seen or heard before both are there, and then the first word is.
  choose("astra");
  let slow = gate();
  characterReady = slow.closed;
  answering = slow.closed;
  click("start");
  await wait(300);
  let early = false;
  let loudEarly = false;
  let revealed = 0;
  let loudFrom = 0;
  let loudTo = 0;
  let ticked = performance.now();
  let slowest = 0; // a covered window is drawn and timed too rarely to see a short word
  const watch = () => {
    if (revealed) slowest = Math.max(slowest, performance.now() - ticked);
    ticked = performance.now();
    const begun = text("state").startsWith("通话中") && !$("incall").hidden;
    if (!begun && (characterSeen() || shown("bar"))) early = true;
    if (!begun && mouth() > 0.3) loudEarly = true;
    if (begun) revealed ||= performance.now();
    if (begun && mouth() > 0.3) { loudFrom ||= performance.now(); loudTo = performance.now(); }
  };
  const watching = setInterval(watch, 10);
  // How much sound leaves the held voice, by the audio's own clock.
  let heard = 0;
  const meter = new AudioContext();
  await meter.audioWorklet.addModule("./microphone-worklet.js");
  const { connect } = AudioNode.prototype;
  AudioNode.prototype.connect = function (to, ...rest) {
    if (this instanceof AudioWorkletNode && this.context !== meter && to instanceof MediaStreamAudioDestinationNode) {
      const packets = new AudioWorkletNode(meter, "packets");
      packets.port.onmessage = ({ data }) => { if (data.some((v) => Math.abs(v) > 200)) heard += data.length / meter.sampleRate; };
      connect.call(meter.createMediaStreamSource(to.stream), packets);
      connect.call(packets, meter.destination);
    }
    return connect.call(this, to, ...rest);
  };
  await wait(1500);
  onConnected = () => { // by the audio's clock: a covered window's timers are slow
    const { gain, context } = farAudio.gain;
    gain.setValueAtTime(0.8, context.currentTime);
    gain.setValueAtTime(0, context.currentTime + 0.7);
  };
  slow.open();
  answering = Promise.resolve();
  await until(() => revealed, 6000);
  characterReady = Promise.resolve();
  await wait(1500);
  clearInterval(watching);
  await picture("revealed");
  onConnected = null;
  AudioNode.prototype.connect = connect;
  meter.close();
  const word = Math.round(heard * 1000);
  check("nothing seen or heard before both are ready", !early && !loudEarly && characterSeen() && !shown("still"), { early, loudEarly, seen: characterSeen(), still: shown("still"), revealed });
  check("the first word is heard whole, and moves the mouth", word >= 680 && word < 850 && loudTo - loudFrom > 250 && loudFrom - revealed < 700, { word, mouth: Math.round(loudTo - loudFrom), after: Math.round(loudFrom - revealed), slowest: Math.round(slowest), visible: document.visibilityState });
  await until(openaiHeard, 2000);
  check("then the voice is heard directly", openaiHeard());
  await hangUp();
  const ended = performance.now();
  const gone = await until(() => portraitSeen("通话已结束", "GPT 娘") && !characterSeen() && !drawing(), 2000);
  check("after a call: portrait, no live character", gone, { settled: Math.round(performance.now() - ended), character: characterSeen(), drawing: drawing(), name: text("name"), status: text("status") });
  choose("claude"); // not before: the window keeps the settings as they are during a call

  // The character takes too long, and then doesn't load at all.
  slow = gate();
  characterReady = slow.closed;
  click("again");
  choose("grok");
  const t = performance.now();
  await start();
  const waited = performance.now() - t;
  farAudio.gain.gain.value = 0.8;
  const voice = await until(() => mouth() > 0.3, 2500);
  const still = shown("still") && !characterSeen() && shown("bar") && text("name") === "Grok 娘";
  await picture("still-in-call");
  slow.open();
  const came = await until(() => opacity("stage") === 1 && !shown("still"), 6000);
  check("slow character: the call begins with the portrait after 3 s", voice && still && waited > 2900 && waited < 5500 && came, { voice, still, waited: Math.round(waited), came });
  await hangUp();
  click("again");
  choose("claude");
  characterReady = Promise.reject(new Error("no character"));
  characterReady.catch(() => {});
  await start();
  await wait(300);
  check("no character: the portrait stays and the call goes on", talking() && portraitSeen("") && !characterSeen() && text("notice") === "角色没有加载出来，这次通话只显示头像", text("notice"));
  await hangUp();
  characterReady = Promise.resolve();
}

// The face follows what happens in the call, with the same rules for all types.
async function checkExpressions() {
  const cases = { "太棒了，我们成功了！": "excited", "我有点不开心。": "sad", "别难过，会好的。": "comfort", "今天辛苦了，慢慢说。": "comfort", "真的吗？居然这样！": "surprised", "哈哈，好玩。": "happy", "你这样我会害羞的": "shy", "哼，太过分了": "angry", "交给我吧": "proud", "让我想想": "think", "今天是星期一。": "calm", "Wow, really?": "surprised", "I'm sorry to hear that.": "sad", "That's amazing!": "excited", "Don't worry.": "comfort", "The glove is made of wool.": "calm" };
  const wrong = Object.entries(cases).filter(([sentence, mood]) => moodOf(sentence) !== mood).map(([sentence]) => `${sentence} ${moodOf(sentence)}`);
  check("moods of sentences", !wrong.length, wrong);
  if ($("choose").hidden) click("again");
  choose("claude");
  await set("type-openai");
  await start();
  await until(() => opacity("stage") === 1, 4000);
  const user = (delta) => far.send({ type: "session.input_transcript.delta", delta });
  const says = (delta) => far.send({ type: "session.output_transcript.delta", delta });
  const shows = (name, ms = 3000) => until(() => face.name === name, ms);
  let widest = 0;
  const watching = setInterval(() => { widest = Math.max(widest, pose().mouthOpen); }, 30);
  user("你好呀");
  const listens = await until(() => face.phase === "listening", 500);
  const thinks = await until(() => face.phase === "thinking" && face.name === "think", 2500);
  says("太棒了，我们成功了！后来听说他走了，我很难过。");
  await wait(600);
  const waits = face.name === "think"; // nothing has been heard yet
  farAudio.gain.gain.value = 0.8;
  const first = await shows("excited");
  await picture("call-excited");
  widest = 0;
  const later = await shows("sad", 6000);
  await wait(300);
  const talks = widest;
  await picture("call-sad");
  farAudio.gain.gain.value = 0;
  const calm = await shows("calm", 5000);
  check("expressions: listens, thinks, follows the sound and not the text", listens && thinks && waits && first && later && calm, { listens, thinks, waits, first, later, calm, now: face.name });
  check("the mouth talks on through the expressions", talks > 0.5, talks);
  says("哈哈，太好玩了。");
  face.cut();
  farAudio.gain.gain.value = 0.8;
  await wait(1200);
  check("no expression for words that were cut off", face.name !== "happy", face.name);
  clearInterval(watching);
  await hangUp();
  click("again");
  await set("expressions", "off");
  await followTone(false);
  await start();
  await until(() => opacity("stage") === 1, 4000);
  user("你好呀");
  says("哈哈，太好玩了。");
  farAudio.gain.gain.value = 0.8;
  await wait(1500);
  check("expressions turned off", face.name === "calm" && pose().smile < 0.9 && mouth() > 0.3, { name: face.name, smile: pose().smile });
  await hangUp();
  click("again");
  await set("expressions", "natural");
  await followTone(true);
  check("a call ends calm", face.name === "calm" && face.state === "idle");
  const { still, player: { act } } = face;
  let moves = 0;
  player.act = (...args) => { moves++; return act.apply(player, args); };
  face.hold("excited");
  const normally = moves;
  face.still = { matches: true };
  face.hold("happy");
  check("expressions with reduced motion: no moves", normally === 1 && moves === 1 && face.name === "happy", { normally, moves });
  face.still = still;
  delete player.act;
  const whole = face.target.smile;
  await set("expressions", "less");
  face.hold("happy");
  check("fewer expressions are weaker too", face.target.smile > 0 && face.target.smile < whole, { whole, less: face.target.smile });
  await set("expressions", "natural");
  face.reset();
}

/** Every face of these characters, with the mouth shut and open, on one picture each. */
async function checkFaces(ids) {
  for (const id of ids) {
    if ($("choose").hidden) click("again");
    choose(id);
    click("try-open");
    const loaded = await until(() => $("faces").children.length && opacity("stage") === 1, 9000);
    if (id === ids[0]) await picture("try-faces");
    const names = [...$("faces").children].map((b) => b.value);
    const sheet = Object.assign(document.createElement("canvas"), { width: 1920, height: 1080 });
    sheet.style = "position:fixed;inset:0;width:100vw;height:100vh;z-index:99;background:#fff";
    const paint = sheet.getContext("2d");
    paint.font = "20px sans-serif";
    const seen = {};
    for (const [i, name] of names.entries()) {
      face.held = name;
      face.show(name); // without its move, which would turn the head
      for (const open of [0, 1]) {
        player.params.mouthOpen = open;
        await wait(open ? 120 : 450);
        for (let i = 0; i < 20 && player.getPose().params.eyeLOpen < (name === "calm" ? 0.9 : 0.5); i++) await wait(30); // not in a blink
        const p = player.getPose();
        if (!open) seen[name] = [p.params.eyeLOpen, p.params.browLY, p.params.browRY, p.params.smile, ...Object.values(p.expr)].map((v) => v.toFixed(1)).join(" ");
        const shot = await createImageBitmap(await (await fetch(player.snapshot())).blob());
        const eyes = player.getAnchor("eyes");
        const width = player.getAnchor("head").scale * shot.width * 1.05, height = width * 0.84;
        const at = [(i % 6) * 320, Math.floor(i / 6) * 540 + open * 270];
        paint.drawImage(shot, eyes.x * shot.width - width / 2, eyes.y * shot.height - height * 0.42, width, height, ...at, 318, 267);
        paint.fillText(`${name} ${open ? "open" : ""}`, at[0] + 8, at[1] + 24);
      }
    }
    player.params.mouthOpen = 0;
    document.body.append(sheet);
    await picture(`faces-${id}`);
    sheet.remove();
    check(`faces of ${id}`, loaded && names.length === 12 && names[1] === "special" && new Set(Object.values(seen)).size >= 9, seen);
    click("try-close");
    check(`${id}: back to the characters`, shown("pick") && !shown("try"));
  }
}

// Each new character: calling, shown, its mouth moving, and how fast it is drawn. Claude to compare.
async function checkCharacters() {
  const size = { width: innerWidth * devicePixelRatio, height: innerHeight * devicePixelRatio };
  const fps = async (width, height) => {
    await ask("check-resize", "resized", { width, height });
    await wait(500); // sharp again
    let frames = 0;
    const from = performance.now();
    while (performance.now() - from < 1000) { await new Promise(requestAnimationFrame); frames++; }
    return Math.round((frames * 1000) / (performance.now() - from));
  };
  for (const id of ["claude", "deepseek", "glm", "kimi", "minimax", "qwen"]) {
    const isNew = id !== "claude";
    if ($("choose").hidden) click("again");
    choose(id);
    const gated = gate();
    answering = gated.closed;
    click("start");
    const name = $("character").querySelector(":checked ~ span").textContent;
    const calling = await until(() => text("status") === "正在接通…" && text("name") === name && $("portrait").querySelector("img").src.includes(id), 1000);
    if (isNew) await picture(`${id}-calling`);
    gated.open();
    answering = Promise.resolve();
    const t = performance.now();
    await until(talking, 10000);
    await until(() => opacity("stage") === 1 && !shown("still"), 6000);
    const closed = pose().mouthOpen;
    farAudio.gain.gain.value = 0.8;
    const moved = await until(() => pose().mouthOpen > 0.5, 2500);
    if (isNew) await picture(`${id}-call`);
    const small = await fps(900, 600);
    const large = await fps(1920, 1080);
    await ask("check-resize", "resized", size);
    check(`${name}: calling, shown, mouth, frames`, calling && characterSeen() && !shown("notice") && closed < 0.2 && moved && small >= 30 && large >= 30, { calling, closed, moved, small, large, ms: Math.round(performance.now() - t) });
    await hangUp();
  }
  click("again");
  choose("claude");
}

async function checkLive() {
  await checkCalling();
  await start();
  await wait(1500);
  check("connected", talking(), [text("state"), text("problem"), text("ended"), text("log")]);
  if (!talking()) return;
  const quiet = mouth();
  farAudio.gain.gain.value = 0.8;
  let loud = 0;
  for (let i = 0; i < 30; i++) { await wait(50); loud = Math.max(loud, mouth()); }
  check("mouth follows the AI voice", loud > 0.5 && quiet < 0.2, { quiet, loud });
  far.send({ type: "session.input_transcript.delta", delta: "喂？" });
  await until(() => shown("caption"), 1000);
  const mine = text("caption");
  far.send({ type: "session.output_transcript.delta", delta: "你好，" });
  far.send({ type: "session.output_transcript.delta", delta: "听得到吗？" });
  far.send({ type: "session.delegation.created", delegation: { id: "d1", target: "client", type: "delegation" } });
  await wait(300);
  check("captions", mine === "我：喂？" && text("caption") === "AI：你好，听得到吗？" && shown("caption"), { mine, caption: text("caption") });
  click("captions");
  const off = !shown("caption");
  click("captions");
  check("captions can be turned off", off && shown("caption"));
  check("delegation answered", received.includes("to service: session.commentary.append"));
  check("camera off by default", text("sending") === "正在发给 OpenAI：麦克风声音" && farVideoTrack?.muted && !shown("preview"), text("sending"));
  await picture("call");
  await checkResize();
  const closed = !shown("details");
  click("more");
  check("details closed by default", closed && shown("details") && /^估算费用：约 \$0\.0\d\d$/.test(text("cost")), text("cost"));
  await picture("call-details");
  click("more");
  const without = await framesSeen();
  click("camera");
  await until(() => shown("preview"), 2000);
  await wait(1000);
  const preview = await framesSeen();
  const onlyLocal = text("sending");
  click("share");
  await until(async () => (await framesSeen()) >= preview + 3, 8000);
  const sent = await framesSeen();
  check("camera preview and sharing are two steps", preview === without && onlyLocal === "正在发给 OpenAI：麦克风声音" && sent >= preview + 3 && text("sending") === "正在发给 OpenAI：麦克风声音、摄像头画面", { without, preview, sent, onlyLocal });
  await picture("sharing");
  click("share");
  click("camera");
  await wait(500);
  check("camera turned off", cameraTrack.readyState === "ended" && !shown("preview"));
  await checkDesktop();
  click("mute");
  check("mute", text("sending") === "没有发送声音和画面" && !microphoneTrack.enabled && $("mute").ariaPressed === "true", text("sending"));
  await hangUp();
  check("hang up", text("ended") === "通话结束：已挂断" && [...$("lines").children].map((p) => p.textContent).filter((l) => !l.startsWith("有卡顿：画面")).join() === "OpenAI 记录的时长：7 秒" && microphoneTrack.readyState === "ended", { ended: text("ended"), lines: text("lines") });
  check("summary", /^0:[1-5]\d$/.test(text("s-time")) && /^约 \$0\.0\d\d$/.test(text("s-cost")), { time: text("s-time"), cost: text("s-cost") });
}

// The stand-in repeats the voice it gets, 100 ms later.
async function checkRvc() {
  const loud = () => mouth() > 0.5;
  const quiet = () => mouth() < 0.1;
  const says = (part, ms = 4000) => until(() => text("rvc-state").includes(part), ms);
  const enabled = () => until(() => !$("rvc-import").disabled, 4000);
  const slide = async (id, value) => {
    $(id).value = value;
    $(id).dispatchEvent(new Event("input"));
    $(id).dispatchEvent(new Event("change"));
    await wait(50);
    await enabled();
  };
  const none = await counts();
  check("RVC is off by default: no process, no connection", !$("rvc-on").checked && !shown("rvc-more") && none.rvc === 0 && !none.rvcStarted, none);
  click("again");
  click("rvc-on");
  const empty = await says("还没有模型");
  await enabled();
  const running = await counts();
  check("RVC turned on: its process runs", empty && running.rvcRunning && running.rvc === 1 && shown("rvc-import") && !shown("rvc-remove") && $("rvc").textContent.includes("只使用你自己的或已获授权的声音"), { state: text("rvc-state"), running });
  click("rvc-import");
  const refused = await says("导入失败：只支持 RVC v2 的模型");
  await enabled();
  click("rvc-import");
  const files = await says("约 370 MB，从 Hugging Face 下载");
  await enabled();
  const asks = shown("rvc-download");
  click("rvc-download");
  const usable = await says("已准备好");
  await enabled();
  check("RVC import, and shared files only when asked", refused && files && asks && usable && !shown("rvc-download") && $("rvc-model").selectedOptions[0].text === "测试声音" && text("rvc-index-value") === "50%", { refused, files, asks, state: text("rvc-state") });
  await slide("rvc-pitch", 4);
  await slide("rvc-index", 0.75);
  check("RVC pitch and index", text("rvc-pitch-value") === "+4 个半音" && text("rvc-index-value") === "75%");
  click("rvc-import");
  await until(() => $("rvc-model").options.length === 2, 3000);
  await enabled();
  const second = $("rvc-model").selectedOptions[0].text;
  const noIndex = !shown("rvc-index");
  click("rvc-remove");
  await until(() => $("rvc-model").options.length === 1, 3000);
  await enabled();
  check("RVC models: another one, removed again", second === "另一个" && noIndex && $("rvc-model").selectedOptions[0].text === "测试声音" && text("rvc-pitch-value") === "+4 个半音", { second, noIndex });
  $("rvc").scrollIntoView({ block: "center" });
  await picture("rvc");

  const begin = async (delay) => {
    tell("check-rvc", { delay });
    await start();
    const changed = await until(() => text("figures").startsWith("变声"), 4000);
    farAudio.gain.gain.value = 0.8;
    return changed;
  };
  const changed = await begin(100);
  const moved = await until(loud, 2000);
  await wait(1500);
  const late = Number(/^变声：比原声晚 (\d+) 毫秒$/.exec(text("figures"))?.[1]);
  check("RVC: the changed voice is heard, the original isn't", changed && moved && !openaiHeard() && loud(), { changed, moved, mouth: mouth() });
  check("RVC: delay shown", late > 230 && late < 450, text("figures")); // 100 + 80 for a block + 60 held back + what waits to be played
  tell("check-rvc", { delay: -1 });
  const followed = await until(quiet, 1500); // the original still sounds
  const back = await until(() => openaiHeard() && loud(), 3000);
  check("RVC stops: back to the original voice", followed && back && talking() && text("notice") === "变声停了。这次通话改用 OpenAI 的声音" && shown("notice"), { followed, back, notice: text("notice") });
  await hangUp();
  check("RVC summary", /变声（测试声音）：比原声晚 \d+–\d+ 毫秒，中位数 \d+；后来改回原声：变声停了$/.test(text("lines")), text("lines"));

  await begin(1500);
  const slow = await until(() => openaiHeard() && text("notice").startsWith("变声跟不上"), 4000);
  check("RVC falls behind: back to the original voice", slow && await until(loud, 1000) && talking(), text("notice"));
  await hangUp();

  await begin(100);
  const before = await counts();
  tell("check-rvc", { drop: true });
  const lost = await until(() => openaiHeard() && loud(), 2000);
  const gone = await counts();
  check("RVC program gone: the call goes on", before.rvcRunning && lost && !gone.rvcRunning && talking() && text("notice") === "变声程序停了。这次通话改用 OpenAI 的声音", { lost, gone, notice: text("notice") });
  await hangUp();
  await start(); // it is still gone
  await until(() => text("notice").includes("没有准备好"), 2000);
  check("RVC not ready: the original voice and why", talking() && openaiHeard() && text("notice") === "变声没有准备好：变声程序停了。这次通话用 OpenAI 的声音", text("notice"));
  await hangUp();

  click("again");
  await set("rvc-on");
  await set("rvc-on");
  const again = await says("已准备好");
  const restarted = await counts();
  await set("rvc-on");
  await wait(300);
  const off = await counts();
  check("RVC turned off: the process has ended", again && restarted.rvcRunning && !off.rvcRunning && !shown("rvc-more"), { again, restarted, off });
  tell("check-rvc", { remove: true });
  await set("rvc-on");
  check("RVC program missing: said so, calls still possible", await says("没有找到变声程序") && !shown("rvc-import") && !$("start").disabled, text("rvc-state"));
  await set("rvc-on");
  await start();
  await wait(1000);
  const last = await counts();
  check("RVC off: a call without it", talking() && openaiHeard() && last.rvc === off.rvc && last.rvcSamples === off.rvcSamples && !shown("notice"), { last, off });
  await hangUp();
}

// GPT-Live's own voice sounds all the time here, so a quiet mouth means it isn't followed.
async function checkVolcano() {
  const say = (delta, start_ms) => far.send({ type: "session.output_transcript.delta", delta, start_ms, end_ms: start_ms + 200 });
  const user = (delta, start_ms) => far.send({ type: "session.input_transcript.delta", delta, start_ms, end_ms: start_ms + 200 });
  /** Like GPT-Live, whose text comes about as fast as it speaks: 5 characters a second. */
  const trickle = async (whole, start_ms) => {
    for (let i = 0; i < whole.length; i++) { say(whole[i], start_ms + i * 200); await wait(200); }
  };
  const loud = () => mouth() > 0.5;
  const quiet = () => mouth() < 0.1;
  const volcano = (options) => tell("check-volcano", { refusals: 0, roundTrip: 0, synthesis: 0, character: 0, onlyOne: false, oneSession: false, idle: 0, quiet: 0, ...options });
  const begin = async (options) => {
    volcano(options);
    await start();
    farAudio.gain.gain.value = 0.8;
    await wait(1000);
  };
  const texts = async () => (await ask("check-volcano-texts", "texts")).texts;
  const heard = async (from) => (await texts()).slice(from).join("");
  const none = await counts();
  check("no Volcano connection before it is chosen", none.volcano === 0 && none.doubao === 0, none);
  click("again");
  await set("type-volcano");
  await set("voice", "marin");
  await set("volcano-voice", "zh_female_xiaohe_uranus_bigtts");
  check("told before a Volcano call", /回复的文字再发给火山引擎/.test($("type-volcano").parentElement.textContent) && shown("types"));
  await begin();
  check("told during a Volcano call", text("sending") === "正在发给 OpenAI：麦克风声音；回复的文字发给火山引擎", text("sending"));
  check("GPT-Live's voice is silent", !openaiHeard() && mouth() < 0.1, mouth());
  say("你好，", 1000);
  say("听得到吗？", 1200);
  const spoke = await until(loud, 1500);
  user("晚到的字", 900);
  await wait(200);
  check("mouth follows Volcano", spoke && loud(), mouth());
  check("Volcano: the face follows", face.name === "light" || face.name === "special", face.name);
  await wait(500);
  check("delay and characters shown", /已发送 8 字，最近一次开口等了 \d+（凑够一段 \d+ \+ 等会话 \d+ \+ 等出声 \d+） 毫秒/.test(text("figures")) && /^估算费用：约 \$0\.\d{3} \+ ¥0\.002$/.test(text("cost")), text("figures") + text("cost"));
  await wait(2300);
  check("quiet after the utterance", quiet(), mouth());
  say("这一句很长。还有", 5000);
  const again = await until(loud, 1500);
  user("等一下", 5600);
  const stopped = await until(quiet, 500);
  say("被打断的后半句", 5500);
  say("和它的后半句尾巴", 5850);
  await wait(1000);
  check("the user interrupts", again && stopped && quiet() && !(await heard(0)).includes("后半句"), { again, stopped, mouth: mouth() });
  say("失败", 9000);
  const back = await until(() => openaiHeard() && loud(), 3000);
  check("falls back to OpenAI's voice", back && talking() && text("log").includes("45000001：refused by the stand-in ***。这次通话改用 OpenAI 的声音") && shown("notice"), { back, state: text("state"), log: text("log").slice(-200) });
  await hangUp();
  check("Volcano summary", /火山引擎：发送 \d+ 字，火山已确认计费 \d+ 字.*读完 2 段；没读完 \d 段：你叫停 \d，火山引擎出错 1；约 \d+ 字没读出来.*从收到文字到开口 \d+–\d+ 毫秒，中位数 \d+，共 2 次/.test(text("lines")) && !/你好|后半句/.test(text("lines")), text("lines"));
  await picture("summary");

  click("again");
  $("volcano-voice").value = "cloned";
  $("volcano-voice").dispatchEvent(new Event("change"));
  check("asks for the id of a cloned voice", shown("volcano-id"));
  await set("volcano-id", "S_check");
  await begin({ refusals: 1 });
  // Refused while the voice was still held back: heard from its first sound, and directly after a pause in it.
  const own = await until(loud, 1000);
  farAudio.gain.gain.value = 0;
  const directly = await until(openaiHeard, 1500);
  check("Volcano refuses the key", own && directly && talking() && text("log").includes("没有开通这项服务（HTTP 403），错误码 45000030：refused by the stand-in ***。Logid：20261228STANDIN"), text("log").slice(-250));
  await hangUp();

  await begin();
  say("挂断前很长。还有", 1000);
  const last = await until(loud, 1500);
  await hangUp();
  check("hang up stops Volcano", last && text("ended") === "通话结束：已挂断" && mouth() === 0 && /没读完 \d 段：挂断 \d；约 \d+ 字没读出来/.test(text("lines")), { last, ended: text("ended"), lines: text("lines") });

  // Volcano 100 ms away, 500 ms for the first sound, as long as real speech. Records what is scheduled to play, and when.
  const pieces = [];
  const { start: play } = AudioBufferSourceNode.prototype;
  AudioBufferSourceNode.prototype.start = function (when, ...rest) {
    if (!this.loop) pieces.push({ when, end: when + this.buffer.duration }); // the waiting tone loops
    return play.call(this, when, ...rest);
  };
  const seconds = () => pieces.reduce((sum, p) => sum + p.end - p.when, 0);
  const ordered = () => pieces.every((p, i) => !i || p.when >= pieces[i - 1].end - 0.001);
  const complete = (whole) => until(() => seconds() > whole.length * 0.2 - 0.01, 8000);
  const real = { roundTrip: 100, synthesis: 500, character: 200 };
  await begin(real);
  const connections = (await counts()).volcano;
  let from = (await texts()).length;
  const one = "好的，我来说说看，今天天气不错。";
  // 晚到的 were said before the reply began; the others during it, but none of them means stop.
  const talk = trickle(one, 5000);
  await wait(1500);
  user("我刚才问的是明天的天气怎么样", 3000);
  await wait(700);
  user("嗯", 6800);
  await wait(900);
  user("今天天气不", 8000);
  await talk;
  const whole = await complete(one);
  check("trickling text: late words, 嗯 and an echo don't cut it", whole && ordered() && (await heard(from)) === one && Math.abs(seconds() - one.length * 0.2) < 0.01, { whole, seconds: seconds(), texts: (await texts()).slice(from) });
  await wait(1200);
  // The user interrupts; the answer to that has already begun.
  pieces.length = 0;
  from = (await texts()).length;
  say("这是一个比较长的回答，", 20000);
  await until(loud, 2500);
  say("你说得对。", 23000);
  await wait(100);
  user("我想换一个话题", 21000);
  await wait(100);
  const cut = pieces.length;
  await wait(2200);
  const answer = pieces.slice(cut).reduce((sum, p) => sum + p.end - p.when, 0);
  check("a real interruption cuts the old reply, not the new one", Math.abs(answer - 1) < 0.01 && (await heard(from)).endsWith("你说得对。"), { answer, texts: (await texts()).slice(from) });
  // A connection that breaks before a sound: the same text again on another one.
  pieces.length = 0;
  tell("check-volcano-drop");
  say("断开重来。", 30000);
  const retried = await until(() => seconds() > 0.99, 4000);
  check("a lost connection loses no text", retried && Math.abs(seconds() - 1) < 0.01 && talking() && !openaiHeard(), { retried, seconds: seconds() });
  await wait(1200);
  await hangUp();
  check("summary without a loss it doesn't tell", /你说话打断 \d；约 \d+ 字没读出来你说话但没有打断：开始回答之前说的，识别得晚 1，短应答 1，回声 1从/.test(text("lines")) && !text("lines").includes("只用了一个连接"), text("lines"));

  pieces.length = 0;
  await begin({ ...real, onlyOne: true });
  from = (await texts()).length;
  const two = "第一句话，第二句也不长。最后一句没有句号";
  await trickle(two, 1000);
  const alone = await complete(two);
  await wait(2400);
  check("second connection refused: still all of it, in order", alone && ordered() && (await heard(from)) === two && Math.abs(seconds() - two.length * 0.2) < 0.01 && !shown("notice"), { alone, seconds: seconds(), texts: (await texts()).slice(from) });
  AudioBufferSourceNode.prototype.start = play;
  await hangUp();
  check("second connection refused: said in the summary", /只用了一个连接，第二个没有成功：.*HTTP 403/.test(text("lines")) && !text("lines").includes("没读"), text("lines"));
}

// Sessions without a sound and other faults: all is spoken, once, in order, without a long wait.
async function checkVolcanoFaults() {
  const say = (delta, start_ms) => far.send({ type: "session.output_transcript.delta", delta, start_ms, end_ms: start_ms + 200 });
  const user = (delta, start_ms) => far.send({ type: "session.input_transcript.delta", delta, start_ms, end_ms: start_ms + 200 });
  const volcano = (options) => tell("check-volcano", { refusals: 0, roundTrip: 100, synthesis: 300, character: 200, onlyOne: false, oneSession: false, idle: 0, quiet: 0, ...options });
  const fault = (faults) => tell("check-volcano-fault", { silent: 0, hanging: 0, errors: 0, ...faults });
  const texts = async () => (await ask("check-volcano-texts", "texts")).texts;
  const pieces = [];
  const { start: play } = AudioBufferSourceNode.prototype;
  AudioBufferSourceNode.prototype.start = function (when, ...rest) {
    pieces.push({ when, end: when + this.buffer.duration, at: performance.now() });
    return play.call(this, when, ...rest);
  };
  const seconds = () => pieces.reduce((sum, p) => sum + p.end - p.when, 0);
  const ordered = () => pieces.every((p, i) => !i || p.when >= pieces[i - 1].end - 0.001);
  const longest = () => Math.max(0, ...pieces.slice(1).map((p, i) => p.when - pieces[i].end));
  let at = 5000;
  /** Speaks one reply. With what was heard of it, in seconds, the first wait and the longest pause. */
  const speak = async (whole, expected = whole.length * 0.2) => {
    pieces.length = 0;
    const from = (await texts()).length;
    const began = performance.now();
    say(whole, (at += 20000));
    await until(() => seconds() > expected - 0.01, 6000);
    await wait(400);
    return { seconds: seconds(), expected, exact: Math.abs(seconds() - expected) < 0.01, ordered: ordered(), wait: Math.round((pieces[0]?.at ?? Infinity) - began), pause: longest(), texts: (await texts()).slice(from) };
  };
  try {
    if ($("choose").hidden) click("again");
    await set("type-volcano");
    await set("volcano-voice", "zh_female_xiaohe_uranus_bigtts");
    check("faster turns are only suggested", $("eagerness").value === "high" ? !shown("quicker") : shown("quicker"), $("eagerness").value);

    // The test of the voice: no OpenAI, no microphone, only after a click, and it can be stopped.
    const before = await counts();
    volcano({ roundTrip: 20, synthesis: 40, character: 40, quiet: 200 });
    click("test-voice");
    const told = /约 \d+ 字收费，约 ¥0\.0\d/.test(text("voice-test-about")) && (await counts()).volcano === before.volcano;
    await picture("voice-test");
    click("voice-test-start");
    await until(() => text("voice-test-state").startsWith("第 2"), 5000);
    click("voice-test-start");
    await until(() => shown("voice-test-copy"), 2000);
    const stopped = text("voice-test-lines").startsWith("测试已停止") && text("voice-test-start") === "再测一次";
    click("voice-test-start");
    const ended = await until(() => shown("voice-test-copy"), 25000);
    const after = await counts();
    await picture("voice-test-result");
    check("test of Volcano's voice", told && stopped && ended && after.openai === before.openai && /^测试结束.*没读完|^测试结束/.test(text("voice-test-lines")) && /静音：开头 20\d–20\d 毫秒/.test(text("voice-test-lines")) && !text("voice-test-lines").includes("没读完"), { told, stopped, ended, openai: [before.openai, after.openai], lines: text("voice-test-lines") });
    click("voice-test-close");

    volcano({ idle: 7000 });
    await start();
    await wait(800);
    user("你好吗", 23800);
    fault({ silent: 1 });
    const silent = await speak("第一段没有声音。");
    check("a silent part is spoken after all, once", silent.exact && silent.ordered && silent.wait < 2000 && silent.texts.length === 2, silent);
    fault({ hanging: 1 });
    const hanging = await speak("一直没有回应。");
    check("a part without an answer is tried again soon", hanging.exact && hanging.ordered && hanging.wait < 3000, hanging);
    fault({ errors: 1 });
    const error = await speak("返回一个错误。");
    check("an error message loses no text", error.exact && error.wait < 2500 && talking() && !openaiHeard(), error);
    fault({ silent: 2 });
    const twice = await speak("两次都没有。", 0);
    const next = await speak("下一段正常。");
    check("silent twice: skipped, and the next one is heard", twice.seconds === 0 && twice.texts.length === 2 && next.exact && next.wait < 1500 && !openaiHeard(), { twice, next });
    await wait(7500);
    const idle = await speak("安静了很久以后。");
    check("no session that waited too long is used", idle.exact && idle.texts.length === 1, idle);
    volcano({ quiet: 300 });
    const trimmed = await speak("去掉静音。然后还有第二句话。", 14 * 0.2 + 0.04 + 0.25);
    check("silence around the sound is left out", trimmed.seconds > 14 * 0.2 + 0.2 && trimmed.seconds < 14 * 0.2 + 0.62 && trimmed.ordered, trimmed);
    await wait(4800); // until all of it has been heard
    await hangUp();
    const lines = text("lines");
    check("summary of silent parts", /火山引擎第一次没有返回声音 4 段：重试后读出 3 段，没读出 1 段/.test(lines) && /没读完 1 段：火山引擎没有返回声音 1；约 6 字没读出来/.test(lines) && /从你说完到出声，估算 .*GPT-Live 1000 \+ 我们 \d+/.test(lines), lines);
    let copy = "";
    const { writeText } = navigator.clipboard;
    navigator.clipboard.writeText = async (value) => { copy = value; };
    click("copy");
    await wait(50);
    navigator.clipboard.writeText = writeText;
    check("reasons are copied, without any text", /没声音：第 1 段第 1 次，8 字；会话已开 \d+ 毫秒；.*最后事件 152；状态码 20000000；.*Connect-Id [0-9a-f-]{36}；这一段最后读出来了/.test(copy) && copy.split("没声音：").length === 6 && !/第一段没有|一直没有回应。/.test(copy), copy.slice(-1500));
    await picture("summary-silent");

    volcano({ oneSession: true });
    await start();
    check("a second call after silent parts", talking(), text("problem") + "/" + text("state") + "/" + $("start").disabled);
    await wait(800);
    at = 5000;
    const alone = await speak("第一句话说完了。第二句话也说完了。");
    check("second session refused: still all of it", alone.exact && alone.ordered && !openaiHeard() && !shown("notice"), alone);
    fault({ silent: 9 });
    say("一直没有声音。", 50000);
    await wait(1500);
    say("还是没有声音。", 60000);
    const back = await until(openaiHeard, 5000);
    check("silent again and again: OpenAI's voice takes over", back && talking() && text("log").includes("连续几段没有返回声音"), text("log").slice(-200));
    fault({});
    await hangUp();
    click("again");
    $("volcano-voice").value = "cloned"; // as before, for the checks that follow
    $("volcano-voice").dispatchEvent(new Event("change"));
    await set("volcano-id", "S_check");
  } finally { AudioBufferSourceNode.prototype.start = play; }
}

// Volcano's stand-in 100 ms away, with text as fast as GPT-Live speaks it. How it really sounds only a real call shows.
async function checkTone() {
  const names = { "别难过，会好的": "gentle", "唉，真可惜": "gentle", "哈哈，太好玩了": "cheerful", "今天是星期一": "", "让我想想": "", "你是不是不太开心": "gentle" };
  const wrong = Object.entries(names).filter(([sentence, name]) => toneOf(sentence) !== name).map(([sentence]) => sentence);
  check("tones of sentences", !wrong.length, wrong);
  tell("check-volcano", { refusals: 0, roundTrip: 100, synthesis: 300, character: 200, onlyOne: false, oneSession: false, idle: 0, quiet: 0 });
  const spoken = () => ask("check-volcano-texts", "texts");
  let at = 5000;
  /** One reply. With its parts, the voice instruction of each, and how long the first sound took. */
  const reply = async (whole) => {
    if (!far.send) throw new Error("not connected: " + ["state", "status", "problem", "blocked-why"].map(text).join(" | "));
    far.send({ type: "session.input_transcript.delta", delta: "你好", start_ms: (at += 20000), end_ms: at + 200 });
    await wait(700);
    const from = (await spoken()).texts.length;
    const began = performance.now();
    let first = 0;
    const watching = setInterval(() => { if (!first && mouth() > 0.5) first = Math.round(performance.now() - began); }, 10);
    for (let i = 0; i < whole.length; i++) {
      far.send({ type: "session.output_transcript.delta", delta: whole[i], start_ms: at + 1000 + i * 200, end_ms: at + 1200 + i * 200 });
      await wait(200);
    }
    await wait(2500);
    clearInterval(watching);
    const { texts, additions } = await spoken();
    return { texts: texts.slice(from), tones: additions.slice(from).map((a) => (a ? JSON.parse(a).context_texts.join() : "")), first, caption: text("caption"), whole };
  };
  const words = (s) => s.replace(/\p{P}/gu, ""); // a mark that is left alone isn't sent
  const right = (r) => words(r.texts.join("")) === words(r.whole) && !/请用/.test(r.texts.join("") + r.caption);
  const soft = "别难过，我就在这里陪着你。你想说的时候，再慢慢告诉我，好不好？";
  if ($("choose").hidden) click("again");
  await set("type-volcano");
  await set("volcano-voice", "zh_female_xiaohe_uranus_bigtts");
  await start();
  farAudio.gain.gain.value = 0;
  await wait(800);
  const plain = await reply("今天是星期一，明天是星期二，后天是星期三。");
  const gentle = await reply(soft);
  const cheerful = await reply("哈哈，太好玩了，我们下次再来一局，好不好？");
  const again = await reply("今天是星期一，明天是星期二，后天是星期三。");
  await hangUp();
  check("tone: none for plain words", right(plain) && right(again) && [...plain.tones, ...again.tones].every((t) => !t), { plain, again });
  check("tone: gentle and cheerful from the second part on, and never spoken", right(gentle) && right(cheerful) && gentle.tones.slice(1).every((t) => /温柔/.test(t)) && gentle.tones.length > 1 && cheerful.tones.slice(1).every((t) => /轻快/.test(t)) && cheerful.tones.length > 1, { gentle, cheerful });
  check("tone: the first sound isn't later", Math.max(gentle.first, cheerful.first, again.first) < plain.first + 250, [plain, gentle, cheerful, again].map((r) => r.first));
  check("tone: counted in the summary", /带语气提示的有 \d+ 段/.test(text("lines")), text("lines"));
  click("again");
  await followTone(false);
  await start();
  await wait(800);
  const off = await reply(soft);
  await hangUp();
  click("again");
  await followTone(true);
  $("volcano-voice").value = "cloned";
  $("volcano-voice").dispatchEvent(new Event("change"));
  await set("volcano-id", "S_check");
  const told = /复刻音色只会换说法/.test(text("tone-about"));
  await picture("chooser-tone");
  await start();
  await wait(800);
  const cloned = await reply(soft);
  await hangUp();
  check("tone: no hint when turned off, nor for a cloned voice", told && right(off) && right(cloned) && [...off.tones, ...cloned.tones].every((t) => !t), { told, off, cloned });
}

async function checkDoubao() {
  const service = (...say) => tell("check-doubao", { say });
  const loud = () => mouth() > 0.5;
  const quiet = () => mouth() < 0.1;
  const before = await counts();
  click("again");
  await set("type-doubao");
  tell("check-doubao", { refusals: 1 });
  await start();
  const remedy = "。请在火山引擎控制台的“开通管理”确认：Key 所在的项目已经开通 Doubao-Seed-Realtime 1.0";
  check("Doubao refuses the key: step, code, reason and log id", text("problem") === "没有接通：第 2 步，验证 Key 和服务：火山引擎 Key 无效，或没有开通这项服务（HTTP 403），错误码 45000030：refused by the stand-in ***。Logid：20261228STANDIN" + remedy && shown("choose") && shown("copy-problem"), text("problem"));
  await picture("chooser-problem");
  tell("check-doubao", { late: 700 });
  click("start");
  await wait(500);
  const calling = shown("cancel") && text("kind") === "豆包 Seed 实时视频";
  click("cancel");
  await wait(600);
  check("Doubao: cancelled while connecting", calling && shown("choose") && !text("problem") && microphoneTrack.readyState === "ended");
  tell("check-doubao", { late: 0 });
  tell("check-doubao", { refuseSession: true });
  await followTone(false);
  await start();
  await followTone(true);
  check("Doubao refuses the session: step, code and reason", text("problem") === "没有接通：第 3 步，建立会话：火山引擎返回错误码 45000001：refused by the stand-in ***" + remedy && shown("choose"), text("problem"));

  await start();
  check("Doubao connected", talking() && text("sending") === "正在发给火山引擎：麦克风声音", text("state") + text("sending") + text("problem"));
  microphoneTone.gain.gain.value = 0.5;
  const from = await counts();
  await wait(2000);
  const to = await counts();
  check("microphone reaches Doubao in real time", Math.abs(to.sounds - from.sounds - 100) < 15 && to.loudest > 8000 && to.pictures === 0, { packets: to.sounds - from.sounds, loudest: to.loudest, pictures: to.pictures });

  const heard = "conversation.item.input_audio_transcription.";
  service({ type: heard + "delta", delta: "你好呀" }, { type: heard + "completed", transcript: "你好呀" });
  await until(() => text("caption") === "我：你好呀", 1000);
  const mine = text("caption");
  await wait(100);
  service({ type: "response.created" }, { type: "response.output_text.delta", delta: "我在，" }, { type: "response.output_text.delta", delta: "你说。" }, { seconds: 1 }, { type: "response.done", response: { usage: { duration_details: { vision_duration_ms: 0, audio_duration_ms: 2500 } } } });
  const spoke = await until(loud, 1500);
  check("Doubao: captions and voice", mine === "我：你好呀" && text("caption") === "AI：我在，你说。" && spoke, { mine, caption: text("caption"), spoke });
  check("Doubao: delay shown", /^豆包：最近一次从你停下到听见 \d+ 毫秒$/.test(text("figures")), text("figures"));
  await wait(1500);
  const ended = quiet();
  service({ type: "response.created" }, { type: "response.output_text.delta", delta: "真没想到，居然下雪了！" }, { seconds: 10 });
  const long = await until(loud, 1500);
  check("Doubao: the face follows", await until(() => face.name === "surprised", 3000), face.name);
  service({ type: "response.canceled" }, { seconds: 1 }, { type: "response.output_text.delta", delta: "迟到" });
  const cut = await until(quiet, 500);
  await wait(500);
  check("Doubao: the user interrupts", ended && long && cut && quiet() && !text("log").includes("迟到"), { ended, long, cut, mouth: mouth() });

  click("camera");
  await until(() => shown("preview"), 2000);
  await wait(1200);
  const preview = await counts();
  click("share");
  await wait(2500);
  const shared = await counts();
  const told = text("sending");
  await picture("sharing-doubao");
  click("share");
  await wait(300);
  const stopped = await counts();
  await wait(1200);
  const later = await counts();
  const rate = shared.pictures;
  check("Doubao: pictures only while sharing", preview.pictures === 0 && rate >= 3 && rate <= 6 && later.pictures === stopped.pictures && told === "正在发给火山引擎：麦克风声音、摄像头画面", { preview: preview.pictures, shared: rate, stopped: stopped.pictures, later: later.pictures, told });
  check("Doubao: picture size", shared.size === "960x720", shared.size);
  click("camera");

  tell("user-click", { id: "desktop" });
  const desktop = await until(async () => (await counts()).pictures >= later.pictures + 2, 8000);
  const desktopTold = text("sending");
  click("desktop");
  await wait(300);
  const desktopOff = await counts();
  await wait(1200);
  check("Doubao: desktop", desktop && desktopTold === "正在发给火山引擎：麦克风声音、桌面画面" && (await counts()).pictures === desktopOff.pictures, { desktop, desktopTold });

  click("mute");
  await wait(200);
  const silent = await counts();
  await wait(700);
  const stillSilent = await counts();
  click("mute");
  await wait(500);
  const back = await counts();
  check("Doubao: mute", stillSilent.sounds === silent.sounds && back.sounds > silent.sounds + 10, { silent: silent.sounds, still: stillSilent.sounds, back: back.sounds });
  tell("check-doubao", { error: "50000000" });
  await until(() => shown("notice") && text("notice").includes("50000000"), 1000);
  check("Doubao: error shown without the key", text("notice") === "火山引擎返回错误码 50000000：refused by the stand-in ***" && talking(), text("notice"));
  await hangUp();
  check("Doubao: hang up", text("ended") === "通话结束：已挂断" && microphoneTrack.readyState === "ended" && mouth() === 0, text("ended"));
  check("Doubao: summary", /^约 ¥0\.\d{3}$/.test(text("s-cost")) && /豆包返回的用量：语音 2\.5 秒，画面 0\.0 秒从你停下到听见 (\d+)–\d+ 毫秒，中位数 \d+，共 [12] 次第 1 次：等.*在本机等播放 \d+ 毫秒(有卡顿：画面最长停了 \d+ 毫秒)?$/.test(text("lines")), text("s-cost") + text("lines"));

  let copied = "";
  Object.defineProperty(navigator, "clipboard", { value: { writeText: async (value) => { copied = value; } } }); // the user's own clipboard stays as it is
  click("copy");
  await wait(100);
  check("copy", copied.startsWith("通话结束：已挂断\n通话方式：豆包 Seed 实时视频\n时长：0:") && copied.includes("\n豆包返回的用量") && text("copied") === "已复制", copied);

  await start();
  tell("check-doubao", { drop: true });
  await until(() => !$("summary").hidden, 3000);
  await wait(1500);
  check("Doubao: a lost connection ends the call", text("ended") === "通话结束：连接中断" && text("lines").startsWith("连不上火山引擎，或连接中断") && !talkingAgain(), { ended: text("ended"), lines: text("lines") });
  const after = await counts();
  check("Doubao: nothing goes to OpenAI or Volcano speech", after.openai === before.openai && after.volcano === before.volcano && before.doubao === 0, { before, after });
}

const talkingAgain = () => shown("incall");

// For checks-memory.js and checks-keys.js.
export { ask, check, click, counts, far, hangUp, microphoneTone, picture, received, set, shown, start, talking, tell, text, toService, until, wait, waiting };

export async function run(probes) {
  ({ mouth, openaiHeard, drawing, pose, player, current, face, waiting } = probes);
  addEventListener("error", (e) => results.errors.push(e.message + (e.error?.stack ?? "")));
  addEventListener("unhandledrejection", (e) => results.errors.push(String(e.reason?.stack ?? e.reason)));
  document.addEventListener("securitypolicyviolation", (e) => results.errors.push(`CSP ${e.violatedDirective} ${e.blockedURI}`));
  try {
    const part = new URLSearchParams(location.search).get("part");
    if (part === "faces") await checkFaces(Object.keys(CHARACTERS));
    else if (part === "import") await checkImports();
    else if (part === "bare") await (await import("./checks-bare.js")).checkBare();
    else if (part === "start") await (await import("./checks-start.js")).checkStart(probes);
    else if (part === "calls") { // the first parts of checkAll, for a quick look
      await until(() => shown("start"), 5000);
      await set("greet");
      await checkLive();
    }
    else if (part === "keys") await (await import("./checks-keys.js")).checkKeys();
    else if (part === "dial") await (await import("./checks-dial.js")).checkDial();
    else if (part === "goodbye") await (await import("./checks-goodbye.js")).checkGoodbye();
    else if (part === "voice") await (await import("./checks-voice.js")).checkVoice(probes);
    else if (part === "ring") await (await import("./checks-ring.js")).checkRing();
    else if (part === "memory") await (await import("./checks-memory.js")).checkMemory();
    else await checkAll();
  } catch (e) {
    results.errors.push(e.stack);
  }
  results.messagesFromHost = received.filter((m) => !/^to service|speech-audio|rvc-audio|output_audio\.delta|"type":"(state|counts)"/.test(m)).map((m) => m.slice(0, 80));
  results.keyInPage = received.some((m) => m.includes("sk-") || m.includes("made-up"));
  tell("results", { results });
}

// ---- Imported characters: a part of its own ----

const toBase64 = async (blob) => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
};

/** A small layered PSD, with the plain colours of its layers unpacked. */
function smallPsd() {
  const [width, height] = [400, 600];
  const layers = [ // from the back: name, left, top, width, height, colour
    ["back hair", 60, 20, 280, 360, [90, 50, 30]], ["body", 100, 300, 200, 300, [70, 130, 180]], ["face", 90, 60, 220, 240, [250, 215, 190]],
    ["eyewhite_L", 215, 140, 50, 36, [255, 255, 255]], ["eyewhite_R", 135, 140, 50, 36, [255, 255, 255]], ["iris_L", 228, 144, 24, 28, [40, 60, 160]], ["iris_R", 148, 144, 24, 28, [40, 60, 160]],
    ["eyelash_L", 212, 134, 56, 8, [20, 10, 10]], ["eyelash_R", 132, 134, 56, 8, [20, 10, 10]], ["mouth_closed", 180, 235, 40, 5, [160, 40, 40]], ["mouth_open", 178, 228, 44, 32, [160, 20, 30]], ["front hair", 80, 30, 240, 80, [120, 70, 40]],
  ];
  const out = [];
  const u8 = (...v) => out.push(...v);
  const u16 = (v) => u8((v >> 8) & 255, v & 255);
  const u32 = (v) => { u16(v >>> 16); u16(v & 65535); };
  const ascii = (s) => u8(...[...s].map((c) => c.charCodeAt(0)));
  const lengthAt = (write) => { const at = out.length; u32(0); write(); const n = out.length - at - 4; out.splice(at, 4, n >>> 24, (n >> 16) & 255, (n >> 8) & 255, n & 255); };
  ascii("8BPS"); u16(1); u8(0, 0, 0, 0, 0, 0); u16(4); u32(height); u32(width); u16(8); u16(3); u32(0); u32(0);
  lengthAt(() => {
    lengthAt(() => {
      u16(layers.length);
      for (const [name, x, y, w, h] of layers) {
        u32(y); u32(x); u32(y + h); u32(x + w); u16(4);
        for (const id of [65535, 0, 1, 2]) { u16(id); u32(2 + w * h); }
        ascii("8BIMnorm"); u8(255, 0, 0, 0);
        lengthAt(() => { u32(0); u32(0); const n = name.length; u8(n); ascii(name); while ((out.length - 0) % 1 || (n + 1 + pad.count) % 4) { u8(0); pad.count++; } pad.count = 0; });
      }
      for (const [, , , w, h, colour] of layers) for (const v of [255, ...colour]) { u16(0); for (let i = 0; i < w * h; i++) out.push(v); }
      if (out.length % 2) u8(0);
    });
    u32(0);
  });
  u16(0);
  const size = width * height * 4;
  return new Blob([new Uint8Array(out), new Uint8Array(size).fill(255)]);
}
const pad = { count: 0 };

async function pick(files, button = "import-files") {
  if (!$("import").open) click("import-open");
  tell("check-pick", { files });
  click(button);
  await wait(50);
  await until(() => !$("import-files").disabled && text("import-state") !== "正在加载…", 20000);
  return text("import-state");
}

async function checkImports() {
  const seen = () => Number(getComputedStyle(current().canvas).opacity);
  const folders = () => ask("check-folders", "folders");
  await until(() => $("start").disabled === false, 3000);
  click("import-open");
  check("import: only one's own or permitted models", text("import").includes("只导入你自己的或已获授权的模型") && text("import").includes("不会上传"));
  await picture("import");

  // What can't be read says why, and leaves nothing behind.
  const refusals = {
    "live2d.moc3": /标准 Live2D 模型，目前还不支持/, "live2d.zip": /标准 Live2D 模型，目前还不支持/, "notes.docx": /不支持 notes\.docx/, "broken.zip": /压缩包打不开/,
    "escape.zip": /不能用的文件名/, "bomb.zip": /最多 256 MB/, "broken.vrm": /没有导入：不是能识别的角色文件/, "closed.png": /没有导入：需要两张图片/,
  };
  const wrong = [];
  for (const [file, reason] of Object.entries(refusals)) {
    const said = await pick([file]);
    if (!reason.test(said)) wrong.push(`${file}: ${said}`);
  }
  const left = await folders();
  check("import: refused with a reason, nothing left behind", !wrong.length && !left.folders.length && !left.escaped && shown("pick"), { wrong, left });
  await picture("import-refused");

  tell("check-file", { name: "small.psd", content: await toBase64(smallPsd()) });
  const { importModel, packLivLiv } = await import("@livliv-dev/player/import");
  await ask("check-file", "filed", { name: "small.livliv", content: await toBase64(await packLivLiv(await importModel(new File([smallPsd()], "small.psd")))) });
  const cases = [
    { id: "png", files: ["closed.png", "open.png", "闭眼.png"], can: /张嘴：有　眨眼：有　头发飘动：没有/ },
    { id: "psd", files: ["small.psd"], can: /张嘴：有　眨眼：有/ },
    { id: "livliv", files: ["small.livliv"], can: /张嘴：有　眨眼：有/ },
    { id: "pack-folder", files: ["{characters}\\claude"], button: "import-folder", can: /张嘴：有　眨眼：有　头发飘动：有/ },
    { id: "pack-zip", files: ["pack.zip"], can: /张嘴：有　眨眼：有　头发飘动：有/ },
    { id: "vrm", files: ["{sample}\\VRM1_Constraint_Twist_Sample.vrm"], can: /张嘴：有　眨眼：有　头发飘动：有.*开心.*作者：pixiv Inc\..*所有人都可以使用.*vrm\.dev/ },
  ];
  for (const { id, files, button, can } of cases) {
    const from = performance.now();
    if (id === "vrm") check("three.js is only loaded for a VRM", !performance.getEntriesByType("resource").some((e) => e.name.includes("/vendor/three")));
    const said = await pick(files, button);
    const ready = !$("own-save").disabled && shown("setup");
    const ms = Math.round(performance.now() - from);
    const report = text("own-report");
    await until(() => seen() === 1, 2000);
    await picture(`${id}-setup`);
    check(`import ${id}: loaded, and says what it can do`, ready && can.test(report), { said, report, ms });
    if (!ready) { if (shown("setup")) click("own-cancel"); continue; }
    if (id === "png") {
      const before = current().view.zoom;
      $("own-size").value = 25;
      $("own-size").dispatchEvent(new Event("input"));
      $("own-height").value = 10;
      $("own-height").dispatchEvent(new Event("input"));
      const { zoom, y } = current().view;
      check("import: size and height", Math.abs(zoom / before - Math.SQRT2) < 0.01 && Math.abs(y - 0.1) < 0.01, { before, zoom, y });
      $("own-size").value = $("own-height").value = 0;
      $("own-size").dispatchEvent(new Event("input"));
    }
    $("own-name").value = id === "png" ? "<b>图片</b>角色" : `我的 ${id}`;
    click("own-save");
    const saved = await until(() => shown("pick"), 5000);
    const label = $("character").querySelector(":checked").parentElement;
    await until(() => label.querySelector("img").naturalWidth === 480, 2000);
    check(`import ${id}: saved and chosen, with a portrait`, saved && label.querySelector("span").textContent === (id === "png" ? "<b>图片</b>角色" : `我的 ${id}`) && label.querySelector("img").naturalWidth === 480 && !label.querySelector("b") && shown("own-adjust"), { problem: text("own-state"), name: label.textContent, width: label.querySelector("img").naturalWidth });
    await callOwn(id, id === "vrm" ? ["type-openai", "type-volcano", "type-doubao"] : ["type-openai"]);
  }
  await picture("chooser-own");

  // The VRM's own expressions, with the mouth shut and open.
  click("try-open");
  await until(() => $("faces").children.length && seen() === 1, 9000);
  const canvas = new OffscreenCanvas(6 * 320, 4 * 270);
  const context = canvas.getContext("2d");
  const weights = {};
  let n = 0;
  for (const button of $("faces").children) {
    button.click();
    for (const open of [0, 1]) {
      current().params.mouthOpen = open;
      await wait(open ? 150 : 500);
      const shot = await createImageBitmap(await (await fetch(current().snapshot())).blob());
      const { x, y, scale } = current().getAnchor("head");
      const width = scale * shot.width * 2.6;
      const at = [(n % 6) * 320, (Math.floor(n / 6) * 2 + open) * 270];
      context.drawImage(shot, x * shot.width - width / 2, y * shot.height - width * 0.42, width, width * 0.84, ...at, 318, 267);
      context.font = "22px sans-serif";
      context.fillText(button.value + (open ? " open" : ""), at[0] + 8, at[1] + 24);
    }
    weights[button.value] = Object.entries(current().getPose().expr).filter(([, v]) => v > 0.05).map(([k, v]) => `${k} ${v.toFixed(1)}`).join();
    n++;
  }
  current().params.mouthOpen = 0;
  await ask("check-file", "filed", { name: "vrm-faces.png", content: await toBase64(await canvas.convertToBlob()) });
  click("try-close");
  await wait(400);
  check("vrm: its own expressions are used", /happy/.test(weights.happy) && /sad/.test(weights.sad) && /angry/.test(weights.angry) && /surprised/.test(weights.surprised) && !weights.calm, weights);

  // A compressed VRM can't be read, and says so.
  const sample = [...$("character").querySelectorAll("input")].at(-1).value;
  const vrm = new Uint8Array(await (await fetch(`https://imported.example/${sample}/files/VRM1_Constraint_Twist_Sample.vrm`)).arrayBuffer());
  const head = new TextDecoder().decode(vrm.subarray(20, 20 + new DataView(vrm.buffer).getUint32(12, true)));
  const marked = head.replace('"KHR_materials_unlit"', '"KHR_draco_mesh_compression"').trimEnd();
  const json = new TextEncoder().encode(marked.padEnd(marked.length + ((4 - (marked.length % 4)) % 4)));
  const start = new Uint8Array(20);
  const words = new DataView(start.buffer);
  [0x46546c67, 2, 20 + json.length, json.length, 0x4e4f534a].forEach((v, i) => words.setUint32(i * 4, v, true));
  await ask("check-file", "filed", { name: "draco.vrm", content: await toBase64(new Blob([start, json])) });
  const packed = await pick(["draco.vrm"]);
  check("import: a compressed VRM says so", /用 Draco 压缩过/.test(packed), packed);
  $("import").close();

  // Changing one, and cancelling.
  const before = (await folders()).folders.length;
  click("own-adjust");
  await until(() => !$("own-save").disabled, 9000);
  $("own-name").value = "新名字";
  click("own-save");
  await until(() => shown("pick"), 5000);
  check("import: adjusted", $("character").querySelector(":checked ~ span").textContent === "新名字" && (await folders()).folders.length === before);
  await pick(["closed.png", "open.png"]);
  click("own-cancel");
  await wait(400);
  const after = (await folders()).folders.length;
  await until(() => !drawing(), 2000); // the chosen one is drawn once ahead of a call
  check("import: cancelled, nothing left behind", shown("pick") && after === before && !drawing(), { before, after, drawing: drawing() });

  // The built-in ones still work after another player, and removing goes back to one of them.
  choose("astra");
  await callOwn("astra-after", ["type-openai"]);
  $("character").querySelectorAll("input")[9].click();
  await wait(200);
  click("own-remove");
  await until(() => $("character").querySelectorAll("input").length === 9 + before - 1, 2000);
  check("import: removed, back to a built-in one", $("character").querySelector(":checked").value === "claude" && (await folders()).folders.length === before - 1 && !shown("own-adjust"), (await folders()).folders.length);
}

/** A call with the chosen character in each of these types: revealed, talking, its face following, and how fast. */
async function callOwn(id, types) {
  const seen = () => Number(getComputedStyle(current().canvas).opacity);
  for (const type of types) {
    if ($("choose").hidden) click("again");
    await set(type);
    if (type === "type-volcano") tell("check-volcano", { refusals: 0, roundTrip: 0, synthesis: 0, character: 0, onlyOne: false, oneSession: false, idle: 0, quiet: 0 });
    click("start");
    const portrait = await until(() => shown("still") && $("portrait").querySelector("img").naturalWidth === 480, 1500);
    await until(() => talking() || text("problem"), 15000);
    const revealed = await until(() => seen() === 1 && !shown("still"), 9000);
    const quietMouth = pose2().mouthOpen;
    const words = "太棒了，我们成功了！";
    if (type === "type-openai") farAudio.gain.gain.value = 0.8;
    if (type === "type-doubao") tell("check-doubao", { say: [{ type: "response.created" }, { type: "response.output_text.delta", delta: words }, { seconds: 3 }] });
    else far.send({ type: "session.output_transcript.delta", delta: words, start_ms: 1000, end_ms: 2000 });
    const moved = await until(() => pose2().mouthOpen > 0.4, 4000);
    const follows = await until(() => face.name === "excited", 4000);
    await wait(250);
    const still = pose2().mouthOpen;
    await picture(`${id}-call${type === "type-openai" ? "" : type.slice(4)}`);
    let speed = {};
    if (type === "type-openai" && id !== "psd" && id !== "livliv") {
      const size = { width: innerWidth * devicePixelRatio, height: innerHeight * devicePixelRatio };
      speed = { small: await fps(900, 600), large: await fps(1920, 1080), card: current().gl ? current().gl.getParameter(current().gl.getExtension("WEBGL_debug_renderer_info")?.UNMASKED_RENDERER_WEBGL ?? current().gl.RENDERER) : "2D" };
      await ask("check-resize", "resized", size);
    }
    check(`${id} in a call, ${type.slice(5)}: revealed, mouth, face`, portrait && revealed && quietMouth < 0.2 && moved && follows && !text("problem"), { portrait, revealed, quietMouth, moved, still, face: face.name, follows, ...speed, problem: text("problem") });
    await hangUp();
  }
  click("again");
  await set("type-openai");
}
const pose2 = () => current().getPose().params;

async function fps(width, height) {
  await ask("check-resize", "resized", { width, height });
  await wait(500); // sharp again
  let frames = 0;
  const from = performance.now();
  while (performance.now() - from < 1000) { await new Promise(requestAnimationFrame); frames++; }
  return Math.round((frames * 1000) / (performance.now() - from));
}

async function checkAll() {
  await until(() => shown("start"), 5000);
  await set("greet"); // off here: checks-start.js has it on
  await checkChooser();
  await checkVoices();
  await checkLive();
  await checkCharacters();
  await checkExpressions();
  await checkRvc();
  await checkVolcano();
  await checkVolcanoFaults();
  await checkTone();
  await checkDoubao();
  click("again");
  choose("kimi");
  await wait(300);
  await ask("check-reload", "state");
  check("the last choice is back", $("character").querySelector(":checked").value === "kimi" && $("type-doubao").checked && $("volcano-voice").value === "cloned" && $("volcano-id").value === "S_check" && $("pace").value === "fast");
}
