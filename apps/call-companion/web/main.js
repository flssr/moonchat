import { Player } from "@livliv-dev/player";
import { importModel } from "@livliv-dev/player/import";
import { framing, inspect, kindOf, loadOwn, portrait, portraitOf, reasonOf, terms, withStarryIris } from "./own-characters.js";
import { startLipSync } from "@livliv-dev/player/voice";
import { langcoreFiles } from "langcore-adapter";
import { CHARACTERS, credits } from "./characters.js";
import { Face, FACES } from "./expressions.js";
import * as companion from "./companion.js";
import * as direct from "./direct.js";
import { ready, showKeys, showRefused } from "./keys.js";
import { Ear, Goodbye } from "./goodbye.js";
import * as money from "./money.js";
import { Smoothness } from "./smoothness.js";
import * as voiceTest from "./voice-test.js";
import { askHost, exchangeSdp, onHostMessage, tellHost } from "./host.js";
import { TYPES } from "./types.js";
import { WaitingTone } from "./waiting-tone.js";
import { Wave } from "./wave.js";

const ENDS_SOON_S = 60;
const TELL_SPENT_S = 5;
const NOTICE_MS = 10000;
const RESIZED_MS = 150;
const FADE_MS = 300; // as in index.html
const SEEN_WITHIN_MS = 3000; // after connecting. A character that takes longer comes in during the call.
const REASONS = {
  close_requested: "已挂断", cancelled: "已取消", goodbye: "道别后结束", expired: "到了服务商的单次时长上限", content: "被安全过滤器结束",
  connection_lost: "连接中断", remote_hangup: "对方挂断", close_unconfirmed: "已挂断，没有收到服务端确认", failed: "没有接通",
};
const $ = (id) => document.getElementById(id);
const setText = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };
const layered = new Player($("stage"), { lang: "zh-CN" });
let player = layered; // the one in use. A VRM and a PNGTuber have another, on a canvas of their own.

const auto = new URLSearchParams(location.search).has("auto");
const test = auto ? await import("./checks.js") : null;
const devices = {
  exchange: test?.exchange ?? exchangeSdp,
  microphone: test?.microphone ?? (() => navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })),
  camera: test?.camera ?? (() => navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720 } })),
  silent: auto,
};

const face = new Face(player, () => lipSync?.level ?? 0);

const waiting = new WaitingTone(auto);

const wave = new Wave($("wave"));
let voiceOnly = false; // a call without pictures: no camera, no sharing, no moving character

let host = null; // { settings, voices, volcanoVoices, keys, rvc }, from the native window
let call = null; // any class with the interface described in live-call.js
let cancelled = false; // by the user, before it was connected
let began = 0; // when it was connected, 0 before
let seconds = null; // { audio, video }: how long without and with a picture
let ticker = 0;
let lipSync = null;
let heard = null; // the stream the mouth follows
let camera = null;
let desktop = null;
let picking = false;
let sharing = null; // "camera", "desktop" or null: one video track is sent at a time
let muted = false;
let goodbye = null; // listens for one while the call goes on
let ear = null; // on the microphone, once it matters whether the user is speaking
let endedBy = ""; // "goodbye"
let toldSpent = 0; // seconds into the call
let endsSoon = false;
let captions = true;
let noticeTimer = 0;

function showProblem(text) {
  setText("problem", text);
  $("copy-problem").hidden = !text;
  setText("copy-problem", "复制错误");
  showRefused(text);
}

$("problem").addEventListener("settled", () => showProblem(""));

const words = (type) => (voiceOnly ? { ...type, ...type.voice } : type);
const type = () => words(TYPES[host.speaker]);
/** A voice call can have a type of its own. Until one is chosen it has that of the video calls. */
const speaker = ({ settings }) => (voiceOnly && settings.voiceSpeaker) || settings.speaker;

// ---- Before a call ----

function option(value, label) {
  const element = document.createElement("option");
  element.value = value;
  element.textContent = label;
  return element;
}

for (const id of Object.keys(TYPES)) {
  const card = document.createElement("label");
  card.className = "card";
  const input = document.createElement("input");
  Object.assign(input, { type: "radio", name: "type", value: id, id: `type-${id}` });
  input.onchange = () => save({ [voiceOnly ? "voiceSpeaker" : "speaker"]: id });
  const title = document.createElement("strong");
  const line = (text, className) => {
    const element = document.createElement("span");
    element.textContent = text;
    element.className = className;
    return element;
  };
  const key = line("", "key");
  key.id = `key-${id}`;
  card.append(input, title, line("", "who"), line("", "receives soft"), line("", "price soft"), key);
  $("types").append(card);
}

/** Voice or video. It stays until the next choice, and never changes during a call. */
function setMode(voice) {
  if (call) return;
  if (voice !== voiceOnly) tellHost("mode", { voice });
  voiceOnly = voice;
  document.body.classList.toggle("voice", voice);
  $(voice ? "mode-voice" : "mode-video").checked = true;
  for (const [id, type] of Object.entries(TYPES)) {
    const { name, who, receives, price } = words(type);
    const card = $(`type-${id}`).parentElement;
    card.hidden = !voice && Boolean(type.voiceOnly);
    card.querySelector("strong").textContent = name;
    for (const [part, text] of Object.entries({ who, receives, price })) card.querySelector(`.${part}`).textContent = text;
  }
  setText("start", voice ? "开始语音通话" : "开始通话");
  setText("hint", `${voice ? "只用麦克风，不用摄像头，也不录音。" : "摄像头默认关闭。"}通话不限时长，挂断前一直计费，费用由你自己的 API 账户承担。`);
  if (host) {
    host.speaker = speaker(host);
    showSettings();
  }
  if (voice) player.pause();
}

$("mode-voice").onchange = $("mode-video").onchange = () => setMode($("mode-voice").checked);
setMode(false);

/** The native window saves the settings and answers with the state, which fills the page again. */
function save(change) {
  tellHost("save-settings", { settings: change });
}

function saveVolcanoVoice() {
  const chosen = $("volcano-voice").value;
  const own = chosen === "other" || chosen === "cloned";
  $("volcano-id-row").hidden = !own;
  const id = own ? $("volcano-id").value.trim() : chosen;
  if (id) save({ volcanoKind: chosen === "cloned" ? "cloned" : "stock", volcanoVoice: id });
  else $("volcano-id").focus();
}

function showSettings() {
  const { settings, voices, volcanoVoices, keys } = host;
  showKeys(host);
  showCharacters();
  $(`type-${host.speaker}`).checked = true;
  for (const element of document.querySelectorAll("[data-for]")) element.hidden = !element.dataset.for.split(" ").includes(host.speaker);
  showOwnVoice();
  $("voice").replaceChildren(...voices.map((v) => option(v.id, v.name)));
  $("volcano-voice").replaceChildren(...volcanoVoices.map((v) => option(v.id, v.name)), option("other", "其他官方音色（填写 ID）"), option("cloned", "我复刻的音色（填写 ID）"));
  const listed = settings.volcanoKind === "stock" && volcanoVoices.some((v) => v.id === settings.volcanoVoice);
  $("volcano-voice").value = listed ? settings.volcanoVoice : settings.volcanoKind === "cloned" ? "cloned" : "other";
  $("volcano-id").value = listed ? "" : settings.volcanoVoice;
  $("volcano-id-row").hidden = listed || !["volcano", "doubao"].includes(host.speaker);
  for (const id of ["voice", "eagerness", "pace", "style", "expressions"]) $(id).value = settings[id];
  face.amount = settings.expressions;
  $("follow-tone").checked = settings.followTone;
  $("greet").checked = settings.greet;
  setText("tone-about", "让 AI 留意你怎么说，再调整自己的说法和语气。听得准不准要看模型。" + (host.speaker === "volcano" && settings.volcanoKind === "cloned" ? "复刻音色只会换说法，声音里的语气不变。" : ""));
  $("quicker").hidden = host.speaker !== "volcano" || settings.eagerness === "high";
  $("test-voice").disabled = !keys.speech.chosen;
  showRvc();
  companion.show(host);
  $("start").disabled = !ready(host.speaker);
}

/** The voice of one of the services for voice calls. A voice made there has an id, which can be typed in. */
function showOwnVoice() {
  const { voices } = TYPES[host.speaker];
  if (!voices) return;
  const id = host.settings[`${host.speaker}Voice`];
  const listed = voices.some(([known]) => known === id);
  $("own-voice").replaceChildren(...voices.map(([known, name]) => option(known, name)), option("other", "其他音色（填写 ID）"));
  $("own-voice").value = listed ? id : "other";
  $("own-voice-id").value = listed ? "" : id;
  $("own-voice-row").hidden = listed;
  $("own-key").href = TYPES[host.speaker].console;
  setText("own-limit", TYPES[host.speaker].limit);
}

const saveOwnVoice = (id) => id && save({ [`${host.speaker}Voice`]: id });
$("own-voice").onchange = () => {
  const other = $("own-voice").value === "other";
  $("own-voice-row").hidden = !other;
  if (other) $("own-voice-id").focus();
  else saveOwnVoice($("own-voice").value);
};
$("own-voice-id").onchange = () => saveOwnVoice($("own-voice-id").value.trim());

// ---- The user's own voice model ----

const semitones = (value) => (value > 0 ? `+${value}` : value) + " 个半音";
const percent = (value) => `${Math.round(value * 100)}%`;

function rvcState({ state, missingMb, arrivedMb, program }) {
  switch (state) {
    case "starting": return "正在启动变声程序…";
    case "missing": return `没有找到变声程序 ${program}。通话会用 OpenAI 的声音。`;
    case "empty": return "还没有模型。支持 RVC v2 的 .pth，可以连同 .index 一起选。";
    case "files": return host.rvc.busy ? `正在下载共用文件：${arrivedMb} / ${missingMb} MB` : `这个模型还需要共用文件，约 ${missingMb} MB，从 Hugging Face 下载。`;
    case "loading": return "正在载入模型…";
    case "ready": return "已准备好。在这台电脑上变声，声音会晚一点。";
    default: return "关掉再打开变声，可以重试。";
  }
}

function showRvc() {
  const { rvc } = host;
  $("rvc-on").checked = host.settings.rvc;
  setText("rvc-state", !rvc ? "用你导入的模型改变 AI 的声音。只在这台电脑上处理，模型不会上传。" : [rvc.problem, rvcState(rvc)].filter(Boolean).join("。"));
  $("rvc-state").classList.toggle("problem", Boolean(rvc?.problem) || rvc?.state === "missing");
  $("rvc-more").hidden = !rvc || ["starting", "missing"].includes(rvc.state) || (rvc.state === "failed" && !rvc.models.length);
  if (!rvc) return;
  $("rvc-model").replaceChildren(...rvc.models.map((m) => option(m.id, m.name)));
  $("rvc-model").value = rvc.selected;
  const chosen = Boolean(rvc.selected);
  $("rvc-model").parentElement.hidden = $("rvc-remove").hidden = $("rvc-pitch-row").hidden = !chosen;
  $("rvc-index-row").hidden = !rvc.hasIndex;
  $("rvc-download").hidden = rvc.state !== "files" || rvc.busy;
  $("rvc-pitch").value = rvc.pitch;
  $("rvc-index").value = rvc.index;
  showSliders();
  for (const element of $("rvc-more").querySelectorAll("button, select, input")) element.disabled = rvc.busy;
}

function showSliders() {
  setText("rvc-pitch-value", semitones(+$("rvc-pitch").value));
  setText("rvc-index-value", percent(+$("rvc-index").value));
}

companion.start(save);
$("greet").onchange = () => save({ greet: $("greet").checked });
$("follow-tone").onchange = () => save({ followTone: $("follow-tone").checked });
$("rvc-on").onchange = () => save({ rvc: $("rvc-on").checked });
$("rvc-import").onclick = () => tellHost("rvc-import");
$("rvc-remove").onclick = () => tellHost("rvc-remove", { id: $("rvc-model").value, name: $("rvc-model").selectedOptions[0].text });
$("rvc-model").onchange = () => tellHost("rvc-select", { id: $("rvc-model").value });
$("rvc-download").onclick = () => tellHost("rvc-download");
for (const id of ["rvc-pitch", "rvc-index"]) {
  $(id).oninput = showSliders;
  $(id).onchange = () => tellHost("rvc-set", { pitch: +$("rvc-pitch").value, index: +$("rvc-index").value });
}

for (const id of ["voice", "eagerness", "pace", "style", "expressions"]) $(id).onchange = () => save({ [id]: $(id).value });
$("volcano-voice").onchange = saveVolcanoVoice;
$("volcano-id").onchange = saveVolcanoVoice;
$("design").onclick = () => tellHost("design-voice");

// Paid, so only the user's click starts it.
let testing = null;
let tested = null;
setText("voice-test-about", `用固定的几句话走一遍通话里的朗读过程，中间会安静 20 秒，约 ${Math.round(voiceTest.SECONDS / 10) * 10} 秒。不连接 OpenAI，也不用麦克风。火山引擎会按约 ${voiceTest.CHARACTERS} 字收费，约 ¥${((voiceTest.CHARACTERS * 3) / 10000).toFixed(2)}；可以随时停止。`);
$("test-voice").onclick = () => {
  $("voice-test-lines").replaceChildren();
  $("voice-test-copy").hidden = true;
  setText("voice-test-state", "");
  $("voice-test").showModal();
};
$("voice-test-start").onclick = async () => {
  if (testing) return testing.stop();
  $("voice-test-lines").replaceChildren();
  $("voice-test-copy").hidden = true;
  setText("voice-test-start", "停止");
  testing = voiceTest.testVoice({ silent: devices.silent, faster: test?.faster, progress: (text) => setText("voice-test-state", text) });
  tested = await testing.done;
  testing = null;
  setText("voice-test-start", "再测一次");
  setText("voice-test-state", "");
  $("voice-test-copy").hidden = false;
  $("voice-test-lines").replaceChildren(...tested.lines.map((text) => Object.assign(document.createElement("p"), { textContent: text })));
};
$("voice-test-copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(["火山声音测试", ...tested.lines, ...tested.details].join("\n"));
    setText("voice-test-state", "已复制");
  } catch (e) {
    setText("voice-test-state", `没能复制：${e.message}`);
  }
};
$("voice-test-close").onclick = () => $("voice-test").close();
$("voice-test").onclose = () => testing?.stop();

// ---- The character ----

const chosen = () => document.querySelector("#character :checked").value;
const ownOne = (id) => (setup?.own.id === id ? setup.own : host.characters.find((c) => c.id === id)); // imported, or undefined

function choice(id, name, src) {
  const label = document.createElement("label");
  const input = Object.assign(document.createElement("input"), { type: "radio", name: "character", value: id });
  input.onchange = () => save({ character: id });
  label.append(input, Object.assign(new Image(), { crossOrigin: "anonymous", src, alt: "", className: "face" }), Object.assign(document.createElement("span"), { textContent: name, className: "name" }));
  return label;
}

for (const [id, { name }] of Object.entries(CHARACTERS)) $("character").append(choice(id, name, ""));

const PACKS = "https://character.example";
const NOBODY = "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><path fill="#c9b5a6" d="M24 11a8 8 0 1 1 0 16 8 8 0 0 1 0-16ZM8 44c0-9 7-14 16-14s16 5 16 14Z"/></svg>');
const isInstalled = (id) => host.installed.includes(id);
const pictureOf = (id) => $("character").querySelector(`[value=${id}] + .face`);

/** A few pixels of a picture that is shown already. Drawn large, they are its blurred colours. */
function softened(picture) {
  if (!picture.naturalWidth) return "none";
  const canvas = Object.assign(document.createElement("canvas"), { width: 24, height: 24 });
  const context = canvas.getContext("2d");
  context.fillStyle = "#efe2d6";
  context.fillRect(0, 0, 24, 24);
  context.imageSmoothingQuality = "high";
  context.drawImage(picture, 0, 0, 24, 24);
  return `url(${canvas.toDataURL()})`;
}

let portraitsDrawn = 0; // makes the page fetch a portrait again that has been drawn anew

/** The imported ones follow the fetched ones, of which only those are offered that are there. */
function showCharacters() {
  for (const id of Object.keys(CHARACTERS)) {
    const picture = pictureOf(id);
    picture.parentElement.hidden = !isInstalled(id);
    if (isInstalled(id) && !picture.getAttribute("src")) picture.src = `${PACKS}/${id}/avatar.png`;
  }
  $("no-characters").hidden = host.installed.length + host.characters.length > 0;
  $("try-open").disabled = !$("no-characters").hidden;
  const shown = [...$("character").children].slice(Object.keys(CHARACTERS).length);
  const list = JSON.stringify([portraitsDrawn, host.characters.map(({ id, name }) => [id, name])]);
  if ($("character").dataset.own !== list) {
    for (const label of shown) label.remove();
    for (const { id, name } of host.characters) $("character").append(choice(id, name, `${portraitOf(id)}?${portraitsDrawn}`));
    $("character").dataset.own = list;
  }
  $("character").querySelector(`[value=${host.settings.character}]`).checked = true;
  $("own-adjust").hidden = $("own-remove").hidden = !ownOne(host.settings.character);
  warmUpSoon();
}

$("credits-list").append(...credits());
$("credits-open").onclick = () => $("credits").showModal();
$("credits-close").onclick = () => $("credits").close();

player.pause(); // it is only drawn during a call
let loading = null; // { id, done }: the last character loaded, or on its way

const players = { layered };

/** The player for a kind of character. Three.js is only fetched for the first VRM. */
async function playerFor(kind) {
  if (players[kind]) return players[kind];
  const [{ BodyPlayer }, body] = await Promise.all([import("@livliv-dev/player/body"), kind === "vrm" ? import("@livliv-dev/player/vrm") : import("@livliv-dev/player/png")]);
  const canvas = Object.assign(document.createElement("canvas"), { className: "stage", hidden: true });
  canvas.ariaLabel = "角色";
  layered.canvas.after(canvas);
  const made = new BodyPlayer(canvas, kind === "vrm" ? new body.VrmBody() : new body.PngBody(), { lang: "zh-CN" });
  made.pause();
  return (players[kind] = made);
}

/** Only one is drawn, moved and seen at a time. */
function switchTo(next) {
  if (player === next) return;
  const { classList } = player.canvas;
  player.pause();
  player.canvas.hidden = true;
  next.canvas.hidden = false;
  next.canvas.classList.toggle("shown", classList.contains("shown"));
  classList.remove("shown");
  next.maxPixelRatio = player.maxPixelRatio;
  player = next;
  player.play();
  face.setPlayer(player);
  if (heard) moveMouth(heard).catch((e) => notice(`口型没有跟上：${e.message}`));
}

function loadCharacter(id) {
  if (loading?.id === id) return loading.done;
  const before = loading?.done.catch(() => {});
  const mine = (loading = { id });
  mine.done = (async () => {
    await before;
    await test?.beforeCharacter();
    const own = ownOne(id);
    if (own) {
      const next = await playerFor(own.kind);
      switchTo(next);
      const { info, expression } = await loadOwn(own, next);
      mine.info = info;
      face.setCharacter(expression, ["light", "happy"]);
      return;
    }
    if (!isInstalled(id)) throw new Error("还没有下载这个角色，可以运行 fetch-characters.cmd");
    switchTo(layered);
    const folder = `${PACKS}/${id}`;
    const [{ files }, pack] = await Promise.all([langcoreFiles(`${folder}/rig.json`), fetch(`${folder}/pack.json`).then((r) => r.json())]);
    await player.load(await withStarryIris(await importModel(files)));
    face.setCharacter(pack.expressions?.find((e) => e.id !== "listen" && e.params), CHARACTERS[id].fits);
  })();
  mine.done.catch(() => { if (loading === mine) loading = null; }); // the next call tries again
  return mine.done;
}

async function moveMouth(stream) {
  heard = stream;
  const sync = await startLipSync(player, stream);
  if (heard !== stream) return sync.stop();
  lipSync?.stop();
  lipSync = sync;
}

const nextFrame = () => new Promise(requestAnimationFrame);

/** Draws the character, still unseen. Resolves when a whole picture of it has been drawn at the size it will have. */
async function prepareCharacter() {
  const wanted = () => call || trying;
  player.play(); // loading and the mouth need its clock
  await loadCharacter(chosen());
  if (!wanted()) { // over meanwhile, but loading has started the drawing again
    player.pause();
    throw new Error("cancelled");
  }
  const own = ownOne(chosen());
  Object.assign(player.view, own ? { zoom: own.zoom, y: own.y } : call ? { zoom: 2.4, y: CHARACTERS[chosen()].y ?? -0.5 } : { zoom: 2.6, y: -0.8 });
  const stage = player.canvas;
  const drawnAt = (ratio) => stage.width === Math.round(stage.clientWidth * ratio);
  do { await nextFrame(); await nextFrame(); } while (wanted() && !drawnAt(Math.min(devicePixelRatio, player.maxPixelRatio)));
}

// Loading the character and drawing it for the first time stops the page for a moment. While the user is still choosing,
// nobody sees that; at the start of a call it was a stutter.
async function warmUp() {
  const busy = () => call || trying || setup || voiceOnly;
  if (busy() || $("choose").hidden) return;
  player.play();
  try {
    await loadCharacter(chosen());
    await nextFrame();
    await nextFrame();
  } catch { } // the call says so if it fails again
  if (!busy()) player.pause();
}

let warming = 0;
function warmUpSoon() {
  clearTimeout(warming);
  warming = setTimeout(warmUp, 400);
}

// Before a call: the chosen character and its faces, to try.
let trying = false;

async function tryFaces() {
  trying = true;
  $("pick").hidden = true;
  $("try").hidden = false;
  $("faces").replaceChildren();
  setText("try-state", "正在加载…");
  try {
    await prepareCharacter();
  } catch (e) {
    if (trying) setText("try-state", `没有加载出来：${e.message}`);
    return;
  }
  if (!trying) return;
  face.reset();
  setText("try-state", "点一下看表情");
  const faces = [["calm", FACES.calm], ...(face.special ? [["special", face.special]] : []), ...Object.entries(FACES).filter(([id]) => id !== "calm")];
  $("faces").append(...faces.map(([id, { label }]) => {
    const button = Object.assign(document.createElement("button"), { className: "button", textContent: label, value: id, ariaPressed: String(id === "calm") });
    button.onclick = () => {
      for (const other of $("faces").children) other.ariaPressed = String(other === button);
      face.hold(id);
    };
    return button;
  }));
  player.canvas.classList.add("shown");
}

// ---- The user's own characters ----

let setup = null; // { own, isNew, from: { zoom, y } }: the one being set up, before it is saved

$("import-open").onclick = () => {
  setText("import-state", "");
  $("import").showModal();
};
$("import-close").onclick = () => $("import").close();
for (const [id, folder] of [["import-files", false], ["import-folder", true]]) $(id).onclick = () => {
  setText("import-state", "正在读取…");
  $("import-files").disabled = $("import-folder").disabled = true;
  tellHost("character-import", { folder });
};

async function onCopied({ character, error }) {
  $("import-files").disabled = $("import-folder").disabled = false;
  setText("import-state", error ?? (character ? "正在加载…" : ""));
  if (!character) return;
  if (call || trying || !$("import").open) return tellHost("character-discard", { id: character.id });
  await setUp({ ...character, kind: kindOf(character.files) }, true);
}

/** Shows an imported character with its name, size and height to change. */
async function setUp(own, isNew) {
  const mine = (setup = { own, isNew, from: { zoom: own.zoom, y: own.y } });
  trying = true;
  if (loading?.id === own.id) loading = null; // so that its report can be made again
  $("own-name").value = own.name.slice(0, 30);
  $("own-size").value = $("own-height").value = 0;
  $("own-swap").hidden = own.kind !== "png";
  $("own-save").disabled = true;
  $("own-report").replaceChildren();
  setText("own-state", "正在加载…");
  $("pick").hidden = true;
  $("setup").hidden = false;
  try {
    player.play();
    await loadCharacter(own.id);
    if (setup !== mine) return;
    const { info } = loading;
    if (isNew) {
      if (info.name && !/^(character|PNGTuber|file)$/i.test(info.name)) $("own-name").value = info.name.slice(0, 30);
      Object.assign(own, framing(player, own.kind));
      mine.from = { zoom: own.zoom, y: own.y };
    }
    const can = await inspect(player, info);
    if (setup !== mine) return;
    showView();
    player.play();
    const mark = (has) => (has ? "有" : "没有");
    const lines = [`张嘴：${mark(can.mouth)}　眨眼：${mark(can.blink)}　头发飘动：${mark(can.hair)}`, `自带表情：${can.expressions.slice(0, 12).join("、") || "没有"}`];
    if (!can.mouth) lines.push("说话时嘴不会动。");
    lines.push(...(own.kind === "vrm" ? terms(info.meta) : []));
    $("own-report").replaceChildren(...lines.map((line) => Object.assign(document.createElement("p"), { textContent: line })));
    setText("own-state", "拖动滑块调整画面，满意后保存。");
    $("own-save").disabled = false;
    setText("import-state", "");
    $("import").close();
    player.canvas.classList.add("shown");
  } catch (e) {
    if (setup !== mine) return;
    loading = null;
    show("choose");
    if (isNew) setText("import-state", `没有导入：${reasonOf(e)}`);
    else showProblem(`这个角色没有加载出来：${reasonOf(e)}`);
  }
}

function showView() {
  const { own, from } = setup;
  own.zoom = from.zoom * 2 ** ($("own-size").value / 50);
  // The head stays where it is while the size changes.
  own.y = (from.y * own.zoom) / from.zoom + $("own-height").value / 100;
  Object.assign(player.view, { zoom: own.zoom, y: own.y });
}
$("own-size").oninput = $("own-height").oninput = showView;

/** Nothing is left of a new one that wasn't saved. */
function endSetup() {
  if (!setup) return;
  const { own, isNew, saved } = setup;
  setup = null;
  $("setup").hidden = true;
  if (!saved) loading = null;
  if (isNew && !saved) tellHost("character-discard", { id: own.id });
}

$("own-cancel").onclick = () => show("choose");
$("own-swap").onclick = () => {
  const { own, isNew, from } = setup;
  own.swapped = !own.swapped;
  setUp(own, isNew).then(() => { if (setup) setup.from = from; });
};
$("own-save").onclick = async () => {
  const { own } = setup;
  $("own-save").disabled = true;
  setText("own-state", "正在保存…");
  try {
    const pictures = await portrait(player, own.kind);
    tellHost("character-save", { id: own.id, name: $("own-name").value, kind: own.kind, zoom: own.zoom, y: own.y, swapped: Boolean(own.swapped), ...pictures });
  } catch (e) {
    onSaved({ error: e.message });
  }
};

function onSaved({ error }) {
  if (!setup) return;
  if (!error) {
    setup.saved = true;
    portraitsDrawn++;
    show("choose");
    return showCharacters();
  }
  player.play();
  setText("own-state", error);
  $("own-save").disabled = false;
}

$("own-adjust").onclick = () => setUp({ ...ownOne(chosen()) }, false);
$("own-remove").onclick = () => tellHost("character-remove", { id: chosen() });

$("try-open").onclick = tryFaces;
$("try-close").onclick = () => show("choose");

/** Fades from the still portrait to the character. */
function showCharacter() {
  smooth?.mark("shown");
  player.canvas.classList.add("shown");
  $("still").classList.add("gone");
  const during = call;
  setTimeout(() => { if (call === during) $("still").hidden = true; }, FADE_MS);
}

function showStill(status, kind = "") {
  // With the waiting tone the microphone opens only when that has ended.
  setText("early", kind && (host.answered || host.sounds.wait === "off") ? type().early ?? "" : "");
  setText("reads", kind ? (voiceOnly ? `麦克风的声音会发给 ${type().company}，不录音。` : "") + companion.receives(host) : "");
  const id = chosen();
  const own = ownOne(id);
  $("portrait").querySelector("img").src = own ? `${portraitOf(id)}?${portraitsDrawn}` : isInstalled(id) ? pictureOf(id).src : NOBODY;
  $("still").style.backgroundImage = own ? `url(${portraitOf(id, "-soft")}?${portraitsDrawn})` : softened(pictureOf(id));
  setText("name", host.agent?.name ?? (own ?? CHARACTERS[id]).name);
  setText("status", status);
  setText("kind", kind);
  $("still").classList.remove("gone");
  $("still").hidden = false;
}

// While the window is being resized the character is drawn with half the pixels each way. With all of them, the graphics
// card inside the processor is too slow and holds up the whole window.
const SHARPEST = player.maxPixelRatio;
let resizing = 0;
addEventListener("resize", () => {
  player.maxPixelRatio = Math.min(SHARPEST, devicePixelRatio) / 2;
  clearTimeout(resizing);
  resizing = setTimeout(() => { player.maxPixelRatio = SHARPEST; }, RESIZED_MS);
});

// ---- During a call ----

/** "choose", "calling", "call" or "summary"; "blocked" when a client's call can't be made, "starting" before it is known */
function show(view) {
  if (view !== "calling") waiting.stop();
  else if (!host.answered) waiting.start(host.sounds);
  if (trying) face.reset();
  trying = false;
  endSetup();
  $("try").hidden = true;
  $("choose").hidden = $("pick").hidden = view !== "choose";
  $("incall").hidden = view !== "call";
  $("summary").hidden = view !== "summary";
  $("cancel").hidden = view !== "calling";
  $("blocked").hidden = view !== "blocked";
  $("still").classList.toggle("calling", view === "calling");
  $("still").classList.toggle("talking", view === "call" && voiceOnly);
  if (view === "choose") $("still").hidden = true;
  if (view !== "call") {
    showDetails(false);
    player.canvas.classList.remove("shown");
  }
  if (view === "summary") {
    setText("again", direct.isOn() ? "再打一次" : "返回");
    $("close").hidden = !host.agent;
  }
  if (view !== "calling" && view !== "call") setTimeout(() => { if (!call && !trying) player.pause(); }, FADE_MS);
  $({ choose: "start", calling: "cancel", call: "hangup", summary: "again", blocked: "blocked-settings" }[view])?.focus({ focusVisible: false });
}

function showDetails(open) {
  $("details").hidden = !open;
  $("more").ariaExpanded = String(open);
}

const called = (who) => (who === "AI" && host.agent?.name) || who;

function log(who, text) {
  let line = $("log").lastElementChild;
  if (line?.dataset.who === who && who !== "系统") line.lastChild.data += text;
  else {
    line = document.createElement("p");
    line.dataset.who = who;
    line.append(`${called(who)}：`, text);
    $("log").append(line);
  }
  $("log").scrollTop = $("log").scrollHeight;
  return line.lastChild.data;
}

function notice(text) {
  log("系统", text);
  setText("notice", text);
  $("notice").hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { $("notice").hidden = true; }, NOTICE_MS);
}

function toggle(id, on, enabled, why = "") {
  const button = $(id);
  button.ariaPressed = String(on);
  button.disabled = !enabled;
  button.title = enabled ? "" : why;
  button.querySelector("b").textContent = on ? "开" : "关";
}

function render() {
  const blind = !began ? "接通后才能用" : "这次用的模型看不了画面";
  toggle("mute", muted, true);
  toggle("camera", Boolean(camera), true);
  toggle("share", sharing === "camera", call?.canSee && camera, call?.canSee ? "先打开摄像头" : blind);
  toggle("desktop", Boolean(desktop), call?.canSee && !picking, blind);
  toggle("captions", captions, true);
  $("caption").hidden = !captions || !$("caption").textContent;
  if (call) {
    const sent = [!muted && "麦克风声音", sharing === "camera" && "摄像头画面", sharing === "desktop" && "桌面画面"].filter(Boolean);
    const also = type().also ? `；${type().also}` : "";
    setText("sending", (!began ? `还没有发送声音${voiceOnly ? "" : "和画面"}` : sent.length ? `正在发给${(/^[A-Z]/i.test(type().company) ? " " : "") + type().company}：${sent.join("、")}` : `没有发送声音${voiceOnly ? "" : "和画面"}`) + (began ? also : ""));
  }
  $("sending").classList.toggle("picture", Boolean(sharing));
  const shown = desktop ?? camera;
  if ($("preview").srcObject !== shown) $("preview").srcObject = shown;
  $("preview").hidden = !shown;
  $("preview").className = desktop ? "" : "mirrored";
}

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const cost = () => type().unpriced ?? `约 ${type().cost(seconds, call.characters)}`;

function tick() {
  const total = (performance.now() - began) / 1000;
  seconds[sharing ? "video" : "audio"] += total - seconds.audio - seconds.video;
  setText("state", `${voiceOnly ? "语音" : ""}通话中 ${clock(total)} · ${type().name}`);
  setText("cost", `估算费用：${cost()}`);
  setText("left", money.inCall(type(), seconds, call.characters, Boolean(sharing)));
  setText("left-more", money.more(type()));
  const low = money.low();
  if (low) notice(low);
  if (total - toldSpent >= TELL_SPENT_S) tellSpent(total);
  if (!endsSoon && call.expiresAt && call.expiresAt - Date.now() / 1000 < ENDS_SOON_S) {
    endsSoon = true;
    notice("快到 OpenAI 规定的单次时长上限了，大约 1 分钟后它会结束通话，可以马上再打");
  }
}

/** Often, so that little is lost if the window is closed in the middle. */
function tellSpent(total) {
  toldSpent = total;
  if (type().dollars) tellHost("spent", { dollars: type().dollars(seconds) });
}

/** What the AI is doing while nothing is heard of it, from the events of the service. */
function phase(text) {
  setText("phase", text);
  $("phase").hidden = !text;
}

let smooth = null; // of the last call

async function startCall() {
  if (call || !host) return;
  showProblem("");
  $("log").replaceChildren();
  for (const id of ["cost", "used", "left", "left-more", "figures", "caption"]) setText(id, "");
  $("notice").hidden = true;
  began = 0;
  cancelled = false;
  endedBy = "";
  toldSpent = 0;
  endsSoon = false;
  money.begin();
  seconds = { audio: 0, video: 0 };
  const events = {
    caption(who, text) {
      companion.said(host, who === "我", text);
      goodbye?.said(who === "我", text);
      const line = log(who, text);
      setText("caption", `${called(who)}：${line.length > 60 ? "…" + line.slice(-60) : line}`);
      $("caption").hidden = !captions;
      if (who === "AI" && type().company === "OpenAI") phase("");
      if (who === "AI") face.aiSaid(text);
      else face.userSaid();
    },
    cut: () => face.cut(),
    notice,
    figures: (text) => setText("figures", text),
    used: (s) => Number.isFinite(s) && setText("used", `OpenAI 记录的时长：${clock(s)}`),
    mark: (name, later) => smooth.mark(name, later),
    phase,
    voice: (stream) => (voiceOnly ? wave.hear(stream) : moveMouth(stream).catch((e) => notice(`口型没有跟上：${e.message}`))),
    end: onEnd,
  };
  companion.begin();
  smooth?.stop();
  smooth = new Smoothness(!voiceOnly);
  let microphoneStream = null;
  const microphone = async () => {
    const stream = await devices.microphone();
    waiting.hush(stream);
    microphoneStream = stream;
    // Not when it is stopped at the end of a call: only when it is gone.
    for (const track of stream.getAudioTracks()) track.onended = () => call && notice("麦克风断开了，AI 听不到你。请接好后挂断再打");
    return stream;
  };
  const mine = (call = new (type().Call)(events, { ...devices, microphone, voiceOnly }, { greeting: host.greeting, recall: host.agent?.memory && ((query) => askHost("recall", { query }).then((answer) => answer.snippets)) }, type().service));
  setText("state", `正在接通… · ${type().name}`);
  showStill("正在接通…", type().name);
  show("calling");
  phase("");
  render();
  const ready = !voiceOnly && prepareCharacter().then(() => true, () => false); // at the same time as connecting
  try {
    await mine.start();
  } catch (e) {
    const text = { NotAllowedError: "没有麦克风权限", NotFoundError: "没有找到麦克风" }[e.name] ?? e.message;
    showProblem(`没有接通：${text}`);
    if (direct.isOn()) direct.failed(text === REASONS.failed ? text : `没有接通：${text}`);
    return;
  }
  if (call !== mine) return;
  began = performance.now();
  smooth.mark("connected");
  tellHost("began");
  goodbye = new Goodbye({
    level: () => (voiceOnly ? wave.level : lipSync?.level ?? 0),
    loud: () => !muted && (ear ??= new Ear(microphoneStream)).loud(),
    ask: async (lines) => type().company === "OpenAI" && (await askHost("goodbye", { lines })).ended,
    count: showFarewell,
    end: () => { endedBy = "goodbye"; hangUp(); },
  });
  const goesOn = () => call === mine && !mine.closing;
  const faded = waiting.stop(goesOn).then(() => { if (goesOn() && muted) mine.setMuted(true); });
  if (type().company === "OpenAI") phase("正在听");
  setText("status", "已接通");
  if (call.model?.endsWith("1.1")) notice("这次用的是 GPT-Live 1.1，官网没有列它的价格，费用按 1.2 估算");
  if (!call.canSee && !voiceOnly) notice("这次用的模型看不了画面，不能共享摄像头和桌面");
  tick();
  ticker = setInterval(tick, 500);
  render();
  if (voiceOnly) {
    wave.listen(microphoneStream);
    wave.show();
    setText("status", "");
    setText("kind", "");
    for (const id of ["early", "reads"]) setText(id, ""); // the call itself says what is sent
    show("call");
    await faded; // the AI greets after it
    if (call === mine) mine.release();
    return;
  }
  const inTime = await Promise.race([ready, new Promise((resolve) => setTimeout(resolve, SEEN_WITHIN_MS))]);
  if (call !== mine) return;
  setText("status", "");
  setText("kind", "");
  show("call");
  if (inTime) showCharacter();
  await faded; // the AI greets after it
  if (call !== mine) return;
  face.reset("call");
  mine.release();
  if (inTime) return;
  const later = await ready;
  if (call !== mine) return;
  if (later) showCharacter();
  else notice(ownOne(chosen()) || isInstalled(chosen()) ? "角色没有加载出来，这次通话只显示头像" : "还没有下载角色，这次通话只显示头像");
}

let copied = []; // only for copying
function onEnd({ reason, lines, details = [], gaps = [] }) {
  smooth.stop();
  copied = began ? [...details, ...smooth.details(gaps)] : details;
  if (began) lines = [...lines, ...smooth.line(gaps)];
  if (began) tick();
  clearInterval(ticker);
  goodbye?.close();
  ear?.close();
  goodbye = ear = null;
  const total = seconds.audio + seconds.video;
  if (began) tellSpent(total);
  const text = endedBy && reason === "close_requested" ? REASONS[endedBy] : REASONS[reason] ?? reason;
  setText("ended", `通话结束：${text}`);
  setText("s-type", (voiceOnly ? "语音通话 · " : "") + type().name);
  setText("s-time", clock(total));
  setText("s-cost", cost());
  showLeft();
  $("lines").replaceChildren(...lines.map((line) => Object.assign(document.createElement("p"), { textContent: line })));
  setText("copied", "实际扣费以服务商账单为准。");
  lipSync?.stop();
  wave.stop();
  face.reset();
  stopTracks(desktop);
  stopTracks(camera);
  call = lipSync = heard = desktop = camera = sharing = null;
  muted = false;
  // Otherwise the host has to end the session, if there is one already.
  tellHost("ended", { connected: Boolean(began) || reason === "close_requested", seconds: Math.round(total) });
  if (!began && !cancelled) showProblem(text);
  if (began) showStill("通话已结束");
  if (began || !direct.isOn()) show(began ? "summary" : "choose");
  else if (cancelled) direct.cancel();
  else direct.failed(text);
  render();
}

/** After a call. The native window has taken its estimate off by the time it tells the balance again. */
function showLeft() {
  const text = money.after(type());
  setText("s-left", text);
  $("s-left").hidden = $("s-left-title").hidden = !text;
}

function showFarewell(left) {
  $("farewell").hidden = left === null;
  if (left !== null) setText("farewell-text", `${host.agent?.name ? "你们" : ""}道别了，${left} 秒后挂断`);
}

$("stay").onclick = () => goodbye?.stop();

function hangUp() {
  if (!call) return;
  goodbye?.close();
  cancelled = !began;
  setText("state", "正在挂断…");
  setText("status", cancelled ? "正在取消…" : "正在挂断…");
  waiting.stop();
  call.hangUp();
}

async function share(source) {
  if (voiceOnly) return;
  const stream = { camera, desktop }[source];
  if (began) tick(); // so far at the old price
  await call?.shareVideo(stream?.getVideoTracks()[0] ?? null);
  sharing = call && stream ? source : null;
  render();
}

const stopTracks = (stream) => { for (const track of stream?.getTracks() ?? []) track.stop(); };

/** Keeps this window out of the picker, which could freeze on it. See "picking" in host/HostWindow.cs. */
function hideWindow() {
  return new Promise((resolve) => {
    const stop = onHostMessage((message) => {
      if (message.type !== "picking") return;
      stop();
      resolve();
    });
    tellHost("picking", { on: true });
  });
}

// Picking a screen or window in the system dialog is the consent, so it is sent right away.
async function startDesktop() {
  if (voiceOnly) return;
  const during = call;
  picking = true;
  render();
  try {
    await hideWindow();
    const stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { max: 10 } }, audio: false });
    if (call !== during) return stopTracks(stream); // the call ended while the dialog was open
    desktop = stream;
    const [track] = stream.getVideoTracks();
    track.contentHint = "detail";
    track.onended = () => desktop === stream && stopDesktop();
    await share("desktop");
  } catch (e) {
    notice(e.name === "NotAllowedError" ? "没有共享桌面" : `共享桌面失败：${e.message}`);
  } finally {
    tellHost("picking", { on: false });
    picking = false;
    render();
  }
}

async function stopDesktop() {
  const stream = desktop;
  desktop = null;
  stopTracks(stream);
  if (sharing === "desktop") await share(null);
  render();
}

async function toggleCamera() {
  if (voiceOnly) return;
  if (camera) {
    if (sharing === "camera") await share(null);
    stopTracks(camera);
    camera = null;
  } else {
    const during = call;
    try {
      const stream = await devices.camera();
      if (call === during && !camera) camera = stream;
      else stopTracks(stream);
    } catch (e) {
      notice({ NotAllowedError: "没有摄像头权限", NotFoundError: "没有找到摄像头" }[e.name] ?? `摄像头不可用：${e.message}`);
    }
  }
  render();
}

$("start").onclick = startCall;
$("hangup").onclick = hangUp;
$("cancel").onclick = () => (direct.isPreparing() ? direct.cancel() : hangUp());
$("mute").onclick = () => { muted = !muted; call.setMuted(muted); render(); };
$("camera").onclick = toggleCamera;
$("share").onclick = async () => {
  if (desktop) await stopDesktop();
  await share(sharing === "camera" ? null : "camera");
};
$("desktop").onclick = () => (desktop ? stopDesktop() : startDesktop());
$("captions").onclick = () => { captions = !captions; render(); };
$("more").onclick = () => showDetails($("details").hidden);
$("again").onclick = () => {
  if (direct.isOn()) return direct.dial();
  companion.leaveNote();
  show("choose");
};
$("copy-problem").onclick = async () => {
  try {
    await navigator.clipboard.writeText(`通话方式：${voiceOnly ? "语音通话 · " : ""}${type().name}\n${$("problem").textContent}${$("key-used").textContent}`);
    setText("copy-problem", "已复制");
  } catch (e) {
    setText("copy-problem", `没能复制：${e.message}`);
  }
};
$("copy").onclick = async () => {
  const text = [$("ended").textContent, `通话方式：${$("s-type").textContent}`, `时长：${$("s-time").textContent}`, `估算费用：${$("s-cost").textContent}`, ...($("s-left").textContent ? [`余额：${$("s-left").textContent}`] : []), ...[...$("lines").children].map((p) => p.textContent), ...copied].join("\n");
  try {
    await navigator.clipboard.writeText(text);
    setText("copied", "已复制");
  } catch (e) {
    setText("copied", `没能复制：${e.message}`);
  }
};
addEventListener("pagehide", hangUp);

const stateArrived = new Promise((resolve) => onHostMessage((message) => {
  if (message.type === "rvc") {
    if (!host) return; // the state that follows has it too
    host.rvc = message.rvc;
    return showRvc();
  }
  if (message.type === "character-copied") return onCopied(message);
  if (message.type === "character-saved") return onSaved(message);
  if (message.type === "balance") {
    money.show(message);
    if (!call && !$("summary").hidden) showLeft();
    return;
  }
  if (message.type === "wrong-place") {
    $("workspace").setCustomValidity("这不像业务空间 ID。请到百炼控制台的“业务空间管理”复制，例如 llm-xxxx，或整个 API Host");
    return $("workspace").reportValidity();
  }
  if (message.type === "asked") return direct.asked(message.what);
  if (message.type !== "state") return;
  host = message;
  host.speaker = speaker(host);
  showSettings();
  direct.stateChanged();
  resolve();
}));
direct.start({ host: () => host, busy: () => Boolean(call || trying || setup || document.querySelector("dialog[open]")), show, showStill, startCall, setMode, kind: () => type().name });
show(new URLSearchParams(location.search).has("direct") ? "starting" : "choose");
tellHost("ready");
if (test) {
  await stateArrived;
  await test.run({ wave, lastStart: () => smooth, mouth: () => lipSync?.level ?? 0, openaiHeard: () => Boolean(call?.voice) && !call.voice.muted, drawing: () => player.raf !== 0, pose: () => player.getPose().params, player, current: () => player, face, waiting });
}
