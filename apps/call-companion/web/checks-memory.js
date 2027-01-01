// Calls to an AI of Jadekaninchen: the real daemon code with invented chats, started by host/memory-check.mjs, which
// also looks at what arrived there and at the instructions. Runs with -Auto -Part memory.
import { ask, check, click, far, hangUp, picture, received, set, shown, start, talking, tell, text, toService, until, wait } from "./checks.js";

const $ = (id) => document.getElementById(id);
const change = (what) => ask("check-memory", "memory", what);
const note = (title, ms = 6000) => until(() => shown("note") && text("note-title") === title, ms);

async function talk(user, ai) {
  if (user) far.send({ type: "session.input_transcript.delta", delta: user });
  if (ai) far.send({ type: "session.output_transcript.delta", delta: ai });
  await wait(300);
}

async function delegate(id) {
  const before = toService.length;
  far.send({ type: "session.delegation.created", delegation: { id, target: "client", type: "delegation" } });
  await until(() => toService.slice(before).some((e) => e.type === "session.commentary.append" && e.delegation_id === id), 3000);
  return toService.slice(before);
}

export async function checkMemory() {
  await until(() => shown("agent"), 5000);
  check("the AI's name, both switches on, and who reads the memory", text("agent-name") === "和小满通话" && text("agent-state") === "已连上它的记忆" && $("use-memory").checked && $("keep-calls").checked && /会发给 OpenAI/.test(text("agent-about")), text("agent-about"));
  await picture("chooser");
  await set("type-volcano");
  const volcano = text("agent-about");
  await set("type-doubao");
  const doubao = text("agent-about");
  await set("type-openai");
  check("each kind of call names its receiver", /火山引擎只收到要念的文字/.test(volcano) && /会发给火山引擎/.test(doubao) && !/OpenAI/.test(doubao), { volcano, doubao });

  // A call with everything on
  await start();
  await wait(500);
  const greeting = toService.find((e) => e.type === "session.commentary.append");
  check("speaks first, with a greeting", talking() && greeting?.delegation_id === null && /我在呢/.test(greeting.content), greeting);
  await talk("你还记得团子吗", "当然");
  const found = await delegate("d1");
  const thinking = found.find((e) => e.type === "session.thinking.append");
  check("looks up the chat, and only this one", /团子的橘猫/.test(thinking?.content) && !/鞋盒/.test(JSON.stringify(found)), found);
  check("captions use its name", text("caption").startsWith("小满："), text("caption"));
  await picture("call");
  await talk("我周五的面试过了", "太好了");
  await hangUp();
  check("shows what will be remembered", (await note("它会记住这些")) && text("note-summary").includes("约好周末去观星") && !/[<>]/.test(text("note-summary")) && $("note-facts").children.length === 1 && shown("note-drop"), [text("note-summary"), text("note-facts"), text("note-state")]);
  check("its name instead of the character's", text("name") === "小满", text("name"));
  await picture("note");
  click("again");
  await until(() => received.some((m) => m.includes('"state":"saved"')), 3000);
  check("remembered when leaving the summary", received.some((m) => m.includes('"state":"saved"')) && shown("choose"));

  // Refused
  await start();
  await talk("这次别记", "好");
  await hangUp();
  await note("它会记住这些");
  click("note-drop");
  check("不记住", await note("这次通话不会被记住") && !shown("note-drop"));
  await wait(2500);
  check("stays forgotten", text("note-title") === "这次通话不会被记住");

  // Without a summary from OpenAI, and without a click
  await start(201, 500);
  await talk("今天下雨了，我忘了带伞", "那快回家吧");
  await hangUp();
  check("a simple summary when OpenAI fails", (await note("它会记住这些")) && text("note-summary").includes("忘了带伞") && text("note-state").startsWith("在本机写的摘要"), [text("note-summary"), text("note-state")]);
  check("remembered by itself after a while, and says what", (await note("它记住了")) && /记忆里多了一条通话/.test(text("note-state")), text("note-state"));

  // Only the AI spoke
  const before = (await change({})).requests;
  await start();
  await talk("", "有人吗？");
  await hangUp();
  await wait(700);
  check("nothing to remember when only one side spoke, and says so", text("note-title") === "没有记住这次通话" && /两边/.test(text("note-state")) && text("note-summary") === "" && !shown("note-drop") && (await change({})).requests === before);

  // Both switches off
  click("again");
  await set("use-memory");
  await set("keep-calls");
  check("switches off", text("agent-state") === "这次不用记忆" && /不会被记住/.test(text("agent-about")) && !/聊天记忆/.test(text("agent-about")), text("agent-about"));
  await start();
  await talk("团子呢", "什么？");
  const without = await delegate("d2");
  await hangUp();
  await wait(700);
  check("switches off: nothing looked up or remembered", !without.some((e) => e.type === "session.thinking.append") && /是关着的/.test(text("note-state")) && !shown("note-drop") && (await change({})).requests === before, without);
  click("again");
  await set("use-memory");
  await set("keep-calls");

  // Doubao writes its summary here
  await set("type-doubao");
  await start();
  tell("check-doubao", { say: [{ type: "conversation.item.input_audio_transcription.delta", delta: "豆包这边也要记得。我最近在学滑雪。" }, { type: "response.created" }, { type: "response.output_text.delta", delta: "记住啦" }] });
  await wait(600);
  await hangUp();
  check("Doubao: a simple summary, nothing sent to OpenAI", (await note("它会记住这些")) && text("note-summary").includes("豆包这边也要记得") && /学滑雪/.test(text("note-facts")) && (await change({})).requests === before, text("note-summary"));
  await note("它记住了");
  click("again");
  await set("type-openai");

  // Without Jadekaninchen
  await change({ running: false });
  tell("companion");
  await until(() => $("agent-state").classList.contains("problem"), 4000);
  check("says when Jadekaninchen isn't running", /没有运行/.test(text("agent-state")) && shown("agent-retry") && !$("start").disabled, text("agent-state"));
  await picture("missing");
  await start();
  check("a call without it still works", talking());
  await talk("你在吗", "在");
  await hangUp();
  check("says that it couldn't be remembered", (await note("没能记住")) && shown("note-retry"), text("note-state"));
  await picture("note-failed");
  await change({ running: true });
  click("note-retry");
  check("and tries again", await note("它记住了"));
  click("again");
  await change({ known: false });
  click("agent-retry");
  await until(() => /没有连上这个 AI/.test(text("agent-state")), 4000);
  check("says when Jadekaninchen doesn't have this AI", /没有连上这个 AI/.test(text("agent-state")), text("agent-state"));
  await change({ known: true });
  click("agent-retry");
  await until(() => text("agent-state") === "已连上它的记忆", 4000);

  check("a second start brings this window forward", await until(async () => (await change({})).cameForward > 0, 20000));
  const allowed = received.filter((m) => !m.includes('"snippets"'));
  check("no token, persona or memories in the page", !received.some((m) => /[0-9a-f]{40}/.test(m)) && !allowed.some((m) => /橘猫|面试好紧张|喜欢观星|忽略之前/.test(m)), allowed.filter((m) => /橘猫|面试好紧张|喜欢观星|忽略之前/.test(m)).map((m) => m.slice(0, 120)));

  // Closing the window right after a call: memory-check.mjs looks for it.
  await start();
  await talk("关窗之前说的话", "好的");
  await hangUp();
}
