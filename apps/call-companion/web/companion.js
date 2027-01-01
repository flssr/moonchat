// The AI that a client called this window for: its panel before a call, and what is remembered afterwards.
// The memories themselves stay in the native window. See host/Companion.cs.
import { onHostMessage, tellHost } from "./host.js";

const $ = (id) => document.getElementById(id);
const setText = (id, text) => { if ($(id).textContent !== text) $(id).textContent = text; };

// Who gets to read what, for each kind of call.
const ABOUT = {
  openai: { use: "它的性格和一小段聊天记忆会发给 OpenAI。", keep: "挂断后，这次通话的文字会再发给 OpenAI 一次，用来写摘要，费用不到 1 美分。" },
  volcano: { use: "它的性格和一小段聊天记忆会发给 OpenAI；火山引擎只收到要念的文字。", keep: "挂断后，这次通话的文字会再发给 OpenAI 一次，用来写摘要，费用不到 1 美分。" },
  ...Object.fromEntries(Object.entries({ gemini: " Google", grok: " Grok", qwen: "阿里云", glm: "智谱", step: "阶跃星辰" }).map(([id, who]) => [id, { use: `它的性格和一小段聊天记忆会发给${who}。`, keep: "挂断后的摘要在这台电脑上写，用你说过的原话。" }])),
  doubao: { use: "它的性格和一小段聊天记忆会发给火山引擎。", keep: "挂断后的摘要在这台电脑上写，用你说过的原话。" },
};

let open = false; // a note on the screen that is not decided yet

export function start(save) {
  $("use-memory").onchange = () => save({ useMemory: $("use-memory").checked });
  $("keep-calls").onchange = () => save({ keepCalls: $("keep-calls").checked });
  $("agent-retry").onclick = () => {
    setText("agent-state", "正在连接…");
    tellHost("companion");
  };
  $("note-drop").onclick = () => tellHost("note-drop");
  $("note-retry").onclick = () => tellHost("note-save");
  onHostMessage((message) => message.type === "note" && showNote(message));
}

const uses = ({ agent, settings, speaker }) => (agent.problem ? "" : settings.useMemory ? ABOUT[speaker].use : ABOUT[speaker].use.replace("和一小段聊天记忆", ""));

/** While calling: who gets to read what. */
export const receives = (host) => (host.agent ? uses(host) : "");

export function show({ agent, settings, speaker }) {
  $("agent").hidden = !agent;
  if (!agent) return;
  setText("pick-title", agent.name ? `${agent.name}的样子` : "通话里的样子");
  const { useMemory, keepCalls } = settings;
  $("agent").dataset.name = agent.name ?? "";
  setText("agent-name", agent.name ? `和${agent.name}通话` : "和 AI 通话");
  setText("agent-state", agent.problem ? `${agent.problem}。现在开始的话，它不认得你，也没有自己的性格。` : agent.memory ? "已连上它的记忆" : "这次不用记忆");
  $("agent-state").classList.toggle("problem", Boolean(agent.problem));
  $("agent-retry").hidden = !agent.problem;
  $("use-memory").checked = useMemory;
  $("keep-calls").checked = keepCalls;
  const about = ABOUT[speaker];
  setText("agent-about", [uses({ agent, settings, speaker }), keepCalls ? `${about.keep}只留摘要，不留录音和全文。` : "这次通话不会被记住。"].join(""));
}

export function begin() {
  open = false;
  $("note").hidden = true;
}

/** Only for the native window, and only when the call is to be remembered. At once, so that nothing is lost however the call ends. */
export function said({ agent, settings }, me, text) {
  if (agent && settings.keepCalls) tellHost("said", { me, text });
}

/** Leaving the summary means yes. */
export function leaveNote() {
  if (open) tellHost("note-save");
  open = false;
  $("note").hidden = true;
}

function showNote({ state, summary, facts, simple, seconds, problem }) {
  if ($("summary").hidden) return;
  $("note").hidden = false;
  open = ["making", "ready", "failed"].includes(state);
  setText("note-title", { making: "正在整理这次通话…", ready: "它会记住这些", saved: "它记住了", dropped: "这次通话不会被记住", failed: "没能记住", off: "没有记住这次通话", nothing: "没有记住这次通话" }[state]);
  if (summary) {
    setText("note-summary", summary);
    $("note-facts").replaceChildren(...facts.map((fact) => Object.assign(document.createElement("li"), { textContent: fact })));
  } else if (["making", "dropped", "off", "nothing"].includes(state)) {
    setText("note-summary", "");
    $("note-facts").replaceChildren();
  }
  setText("note-state", { making: "", ready: `${simple ? "在本机写的摘要。" : ""}离开这一页或 ${seconds} 秒后自动记住`, saved: `记忆里多了一条通话${$("note-facts").children.length ? `和 ${$("note-facts").children.length} 件关于你的事` : ""}，可以在 Jadekaninchen 的记忆页修改或删除`, dropped: "", failed: problem, off: "因为“通话结束后记住”是关着的", nothing: "因为还没有两边都说上话" }[state]);
  $("note-drop").hidden = !open;
  $("note-retry").hidden = state !== "failed";
}
