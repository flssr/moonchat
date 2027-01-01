// The rows with the API keys, one for each key the chosen kind of call needs. The page only knows their names.
import { tellHost } from "./host.js";
import { TYPES } from "./types.js";

const COMPANIES = { openai: "OpenAI", speech: "火山引擎", doubao: "火山引擎", gemini: "Google", grok: "Grok", qwen: "阿里云", glm: "智谱", step: "阶跃星辰" };
const $ = (id) => document.getElementById(id);
let last = null; // what the host has told
let refused = ""; // whose key was refused

const chosenOf = (use) => last.keys[use].list.find((k) => k.id === last.keys[use].chosen);

function button(id, text, label, onclick) {
  return Object.assign(document.createElement("button"), { className: "button", id, textContent: text, ariaLabel: label, onclick });
}

for (const [use, company] of Object.entries(COMPANIES)) {
  const row = Object.assign(document.createElement("div"), { id: `keys-${use}`, className: "key-row" });
  const label = Object.assign(document.createElement("label"), { textContent: `${company} Key` });
  const select = Object.assign(document.createElement("select"), { id: `key-choice-${use}` });
  select.onchange = () => tellHost("choose-key", { use, id: select.value });
  label.append(select);
  const buttons = Object.assign(document.createElement("div"), { className: "row" });
  const id = () => last.keys[use].chosen;
  buttons.append(
    button(`set-${use}`, "添加…", `添加 ${company} Key`, () => tellHost("set-key", { use, id: "" })),
    button(`edit-${use}`, "改名或更换…", `改名或更换 ${company} Key`, () => tellHost("set-key", { use, id: id() })),
    button(`delete-${use}`, "删除", `删除 ${company} Key`, () => tellHost("delete-key", { use, id: id() })),
  );
  row.append(label, buttons);
  $("keys").append(row);
}

/** A key of Aliyun is only good together with the address of its workspace. */
const placeless = (type) => type === "qwen" && !chosenOf("qwen")?.place;

/** Whether every key for this kind of call is chosen. */
export const ready = (type) => TYPES[type].keys.every((use) => last.keys[use].chosen) && !placeless(type);

/** What to say about the first key that isn't, or "". */
export function missing(type) {
  const use = TYPES[type].keys.find((k) => !last.keys[k].chosen);
  const name = /^\w/.test(COMPANIES[use]) ? ` ${COMPANIES[use]}` : COMPANIES[use];
  if (!use) return placeless(type) ? "还没有填阿里云的业务空间 ID" : "";
  return last.keys[use].list.length ? `还没有选好用哪个${name} Key` : `还没有${name} Key`;
}

export function showKeys(host) {
  const before = last?.keys[refused]?.chosen;
  last = host;
  for (const [type, { keys }] of Object.entries(TYPES)) {
    const missing = keys.filter((use) => !chosenOf(use)).map((use) => (last.keys[use].list.length ? `请选择${COMPANIES[use]} Key` : `还没设置：${COMPANIES[use]} Key`));
    if (!missing.length && placeless(type)) missing.push("还没填业务空间 ID");
    $(`key-${type}`).textContent = missing.length ? [...new Set(missing)].join("；") : `Key：${keys.map((use) => chosenOf(use).name).join(" + ")}`;
    $(`key-${type}`).classList.toggle("missing", missing.length > 0);
  }
  for (const use of Object.keys(COMPANIES)) {
    const { list, chosen } = last.keys[use];
    $(`keys-${use}`).hidden = !TYPES[last.speaker].keys.includes(use);
    const select = $(`key-choice-${use}`);
    select.replaceChildren(...list.map(({ id, name }) => Object.assign(document.createElement("option"), { value: id, textContent: name })));
    if (!chosen) select.prepend(Object.assign(document.createElement("option"), { value: "", textContent: list.length ? "请选择" : "还没有 Key", disabled: true }));
    select.value = chosen;
    $(`edit-${use}`).hidden = $(`delete-${use}`).hidden = !chosen;
  }
  if (document.activeElement !== $("workspace")) $("workspace").value = chosenOf("qwen")?.place?.replace(/\.cn-beijing\..*/, "") ?? "";
  $("workspace").disabled = !chosenOf("qwen");
  // The refusal was about the key from before.
  if (refused && host.keys[refused].chosen !== before) $("problem").dispatchEvent(new Event("settled"));
}

/** Names the key that a call was refused with. "" if the problem is another one. */
export function showRefused(problem) {
  const isIt = last && /\b40[13]\b|Key 无效/.test(problem);
  refused = isIt ? TYPES[last.speaker].keys[0] : "";
  $("key-used").textContent = isIt ? `这次用的 Key 是“${chosenOf(refused)?.name}”。` : "";
  $("key-swap").hidden = !isIt;
}

$("workspace").onchange = () => {
  $("workspace").setCustomValidity("");
  tellHost("key-place", { place: $("workspace").value });
};

$("key-swap").onclick = () => {
  if (last.keys[refused].list.length < 2) return tellHost("set-key", { use: refused, id: "" });
  $(`key-choice-${refused}`).scrollIntoView({ block: "center" });
  $(`key-choice-${refused}`).focus();
};
