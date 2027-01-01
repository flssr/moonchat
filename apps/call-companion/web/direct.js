// A call the user asked for in Mondchat or Jadekaninchen: it is made at once with the saved settings. If it can't be, the
// window says what is missing and leads back to where it is set. Without a client, nothing here is used.
import { leaveNote } from "./companion.js";
import { tellHost } from "./host.js";
import { missing } from "./keys.js";

const RVC_MS = 60000; // for loading the user's own voice model
const $ = (id) => document.getElementById(id);
const setText = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };

let page; // { host(), busy(), show(view), showStill(status, kind), startCall(), setMode(voice), kind() } of main.js
let on = false; // this window calls at once, rather than being used to choose
let preparing = false;
let waits = ""; // what the blocked view waits for: "key", "agent" or ""
let again = false; // the user wants to call as soon as the host has looked for the AI again

export const isOn = () => on;

export function start(given) {
  page = given;
  $("blocked-call").onclick = () => {
    if (waits !== "agent") return dial();
    again = true;
    setText("blocked-why", "正在连接…");
    tellHost("companion");
  };
  $("blocked-anyway").onclick = () => dial(true);
  $("blocked-copy").onclick = () => $("copy-problem").onclick().then(() => setText("blocked-copy", $("copy-problem").textContent));
  $("blocked-settings").onclick = () => (page.host().client ? tellHost("open-client") : settings());
  $("blocked-close").onclick = $("close").onclick = () => tellHost("close"); // what is to be remembered is saved then
}

function settings() {
  on = false;
  leaveNote();
  page.show("choose");
}

/** From the host: "" to call, "voice" to call without pictures, or what to show. Never during a call. */
export function asked(what) {
  if (preparing || page.busy()) return;
  if (!what || what === "voice") {
    page.setMode(what === "voice");
    return dial();
  }
  settings();
  if (what === "import") $("import-open").click();
  if (what === "voice-test") $("test-voice").click();
  if (what === "rvc") {
    $("rvc").scrollIntoView({ block: "center" });
    $("rvc-on").focus();
  }
}

export async function dial(withoutAgent = false) {
  if (preparing || page.busy()) return;
  on = true;
  leaveNote();
  const { settings: { rvc }, speaker, agent } = page.host();
  const key = missing(speaker);
  if (key) return block("key", `${key}，设置好就能直接打。`);
  if (agent.problem && !withoutAgent) return block("agent", `${agent.problem}。现在打过去，它不认得你。`);
  if (rvc && speaker === "openai" && !(await voiceReady())) return;
  page.startCall();
}

/** The user's own voice model is loaded when the window opens; the call waits for it. False: cancelled. */
async function voiceReady() {
  const loading = () => ["starting", "loading"].includes(page.host().rvc?.state);
  if (!loading()) return true;
  preparing = true;
  page.showStill("正在准备变声…", page.kind());
  page.show("calling");
  for (const end = performance.now() + RVC_MS; preparing && loading() && performance.now() < end;) await new Promise((resolve) => setTimeout(resolve, 200));
  const go = preparing;
  preparing = false;
  return go;
}

/** Before it was connected. */
export function cancel() {
  preparing = false;
  tellHost("close");
}

export const isPreparing = () => preparing;

/** It could not be connected. */
export function failed(why) { block("", `${why}${/[。！？]$/.test(why) ? "" : "。"}${$("key-used").textContent}`); }

function block(what, why) {
  waits = what;
  page.showStill("", "");
  setText("blocked-why", why);
  setText("blocked-call", what === "" ? "再打一次" : "再试一次");
  $("blocked-call").hidden = what === "key";
  $("blocked-anyway").hidden = what !== "agent";
  $("blocked-copy").hidden = what !== "";
  setText("blocked-copy", "复制错误");
  $("blocked-settings").hidden = what === "agent";
  $("blocked-settings").classList.toggle("main", what === "key");
  setText("blocked-settings", page.host().client ? "去 Jadekaninchen 设置" : "去设置");
  page.show("blocked");
}

/** The host has told the state again: perhaps nothing is missing any more. */
export function stateChanged() {
  if ($("blocked").hidden) return;
  if (again) {
    again = false;
    return dial();
  }
  if (waits !== "key" || missing(page.host().speaker)) return;
  setText("blocked-why", "已经设置好了。");
  setText("blocked-call", "现在拨打");
  $("blocked-settings").classList.remove("main");
  $("blocked-call").hidden = false;
  $("blocked-call").focus({ focusVisible: false });
}
