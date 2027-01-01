// Several keys, and where the time of a Doubao answer goes. Runs with -Auto -Part keys. The stand-in for Doubao only
// takes the second made-up key, the one for Volcano's voice only the first.
import { ask, check, click, hangUp, microphoneTone, picture, received, set, shown, start, talking, tell, text, until, wait } from "./checks.js";
import { ReplyTimes } from "./reply-times.js";

const $ = (id) => document.getElementById(id);
const key = (what, data = {}) => ask("check-key", "key-checked", { what, ...data });
const options = (use) => [...$(`key-choice-${use}`).options].map((o) => o.text).join();
const card = (type) => text(`key-${type}`);

export async function checkKeys() {
  await until(() => shown("start") && card("doubao"), 5000);
  check("the one key from before is chosen everywhere", card("openai") === "Key：Key 1" && card("volcano") === "Key：Key 1 + Key 1" && card("doubao") === "Key：Key 1" && !$("start").disabled, [card("openai"), card("volcano"), card("doubao")]);

  // Refused: which key, and what to do
  await set("type-doubao");
  tell("check-doubao", { refusals: 1 });
  await start();
  check("a refusal names the key", /HTTP 403/.test(text("problem")) && text("key-used") === "这次用的 Key 是“Key 1”。" && shown("key-swap"), text("key-used"));
  await picture("refused");

  const dialog = await key("dialog");
  check("the dialog asks for a key", dialog.problem === "还没有填 Key", dialog.problem);
  const added = await key("save", { use: "doubao", name: "实时视频", secret: "second" });
  check("a new key is chosen for this kind of call only", card("doubao") === "Key：实时视频" && card("volcano") === "Key：Key 1 + Key 1" && added.second && added.first, [card("doubao"), card("volcano")]);
  check("the refusal is gone with another key", !text("problem") && !shown("key-swap") && !shown("copy-problem"));
  check("both can be chosen", options("doubao") === "Key 1,实时视频" && options("speech") === "Key 1,实时视频" && options("openai") === "Key 1", [options("doubao"), options("speech"), options("openai")]);
  check("the file has names only", !/made-up/.test(added.stored) && added.stored.includes("实时视频"), added.stored);
  const wrong = [await key("save", { use: "doubao", name: "实时视频", secret: "second" }), await key("save", { use: "doubao", name: " ", secret: "second" }), await key("save", { use: "doubao", name: "新", secret: "有中文的 key" })].map((r) => r.problem);
  check("says what is wrong with a name or key", /已经有一个/.test(wrong[0]) && /名字/.test(wrong[1]) && /空格或中文/.test(wrong[2]), wrong);
  await picture("two-keys");

  // The delays, with known pauses
  await start();
  check("Doubao with its own key", talking() && !text("key-used") && !shown("key-swap"), text("state") + text("problem"));
  const say = (...events) => tell("check-doubao", { say: events });
  await wait(500);
  microphoneTone.gain.gain.value = 0.5;
  await wait(800);
  microphoneTone.gain.gain.value = 0;
  await wait(400);
  say({ type: "conversation.item.input_audio_transcription.completed" });
  await wait(300);
  say({ type: "response.created" }, { type: "response.output_text.delta", delta: "好。" });
  await wait(600);
  say({ seconds: 1 });
  await wait(1500);
  // The recognised text comes late here, and must not count for a later answer.
  microphoneTone.gain.gain.value = 0.5;
  await wait(500);
  microphoneTone.gain.gain.value = 0;
  await wait(300);
  say({ type: "response.created" }, { seconds: 1 });
  await wait(100);
  say({ type: "conversation.item.input_audio_transcription.completed" });
  await wait(1500);
  say({ type: "response.created" }, { seconds: 1 });
  await wait(300);
  await hangUp();
  const lines = [...$("lines").children].map((p) => p.textContent);
  const [first, second] = lines.filter((l) => l.startsWith("第 ")).map((l) => l.match(/\d+(?= \+|\s毫秒)/g).map(Number));
  const near = (value, want) => value >= want - 60 && value < want + 170;
  check("the wait is split into its parts", first?.length === 4 && near(first[0], 400) && near(first[1], 300) && near(first[2], 600) && first[3] < 220 && lines.some((l) => /共 2 次/.test(l)), lines);
  check("a late text is not counted for the next answer", second?.length === 3 && near(second[0], 300) && lines.filter((l) => l.startsWith("第 ")).length === 2 && lines.some((l) => l.includes("识别结果来得更晚")), second);
  await picture("delays");
  let copied = "";
  Object.defineProperty(navigator, "clipboard", { value: { writeText: async (value) => { copied = value; } } }); // the user's own clipboard stays as it is
  click("copy");
  await wait(100);
  check("the copied result has the details", /连接火山引擎 \d+ 毫秒，建立会话 \d+ 毫秒，说明 \d+ 字，声音在本机排队最久 \d+ 毫秒/.test(copied) && /音量中位数 -\d/.test(copied), copied);
  const held = new ReplyTimes();
  held.spokeAt = 1000;
  held.created(1500);
  held.sound(0, 1600);
  held.released(3000);
  check("waiting for the character counts as waiting here", held.lines()[1].endsWith("等它生成声音 100 + 在本机等播放 1400 毫秒"), held.lines());

  // Changing back, renaming, deleting
  click("again");
  $("key-choice-doubao").value = "1";
  $("key-choice-doubao").dispatchEvent(new Event("change"));
  await until(() => card("doubao") === "Key：Key 1", 2000);
  tell("check-reload");
  await wait(200);
  check("the choice can be changed back", card("doubao") === "Key：Key 1");
  await key("save", { use: "speech", id: "1", name: "语音合成", secret: "" });
  const kept = await key("none");
  check("renamed, with the same key", card("volcano") === "Key：Key 1 + 语音合成" && kept.first, card("volcano"));
  await key("save", { use: "openai", name: "备用", secret: "third" });
  check("OpenAI too", card("openai") === "Key：备用" && card("volcano") === "Key：备用 + 语音合成", card("volcano"));
  const spare = $("key-choice-openai").value;
  await key("save", { use: "openai", name: "第三个", secret: "third" });
  await key("delete", { use: "openai", id: $("key-choice-openai").value });
  await set("type-openai");
  check("after deleting the chosen one of several, the user chooses", card("openai") === "请选择OpenAI Key" && $("start").disabled && $("key-choice-openai").value === "", card("openai"));
  await picture("choose-key");
  await key("delete", { use: "openai", id: spare });
  check("a single key is chosen by itself", card("openai") === "Key：Key 1" && !$("start").disabled);
  check("no key in the page", !received.some((m) => m.includes("made-up")));
}
