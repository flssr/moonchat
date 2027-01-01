// Calls that Mondchat or Jadekaninchen ask for: they start by themselves, or say what is missing. Runs with
// -Auto -Part dial, started by host/dial-check.mjs.
import { checkWaiting } from "./checks-waiting.js";
import { ask, check, click, counts, far, hangUp, picture, received, shown, talking, tell, text, toService, until, wait } from "./checks.js";

const $ = (id) => document.getElementById(id);
const outside = (change) => ask("check-outside", "outside", change);
const asked = (what = "") => ask("check-asked", "was-asked", { what });
const closes = () => received.filter((m) => m.includes('"type":"closed"')).length;
const connected = () => until(talking, 25000);

export async function checkDial() {
  const seenChooser = shown("choose");
  await until(() => shown("cancel"), 5000);
  check("calls by itself, without the first page", !seenChooser && shown("still") && !shown("choose") && !shown("blocked"));
  check("calling: its name, and who gets its memory", text("name") === "小满" && /聊天记忆会发给 OpenAI/.test(text("reads")), [text("name"), text("reads")]);
  await picture("calling");
  await connected();
  check("connected, with camera and screen off", talking() && $("camera").ariaPressed === "false" && $("desktop").ariaPressed === "false" && !shown("preview") && /麦克风声音/.test(text("sending")), text("sending"));
  const greeting = await until(() => toService.some((e) => /我在呢/.test(e.content)), 3000);
  check("greets", greeting);

  // Clicked again during the call, and changed elsewhere meanwhile
  const before = (await counts()).openai;
  await asked();
  await outside({ save: { settings: { pace: "slow", character: "kimi" } } });
  await wait(2500);
  check("a second click makes no second call", talking() && (await counts()).openai === before);
  check("settings changed elsewhere wait for the end of the call", $("pace").value === "normal");
  far.send({ type: "session.input_transcript.delta", delta: "周末去看星星吧" });
  far.send({ type: "session.output_transcript.delta", delta: "好呀" });
  await wait(300);
  await hangUp();
  check("then they count", await until(() => $("pace").value === "slow" && document.querySelector("#character :checked").value === "kimi", 4000));
  await until(() => shown("note-drop"), 6000);
  check("the summary: forget it, call again, close", text("again") === "再打一次" && shown("close") && shown("note-drop") && /离开这一页/.test(text("note-state")), text("note-state"));
  await picture("summary");
  click("again");
  await connected();
  check("calls again at once, with the new settings", talking() && (await counts()).openai > before);
  await hangUp();
  click("close");
  check("closes", await until(() => closes() === 1, 2000));

  // Asked for once more: the window is still there
  await asked();
  await until(() => shown("cancel"), 4000);
  click("cancel");
  check("cancelled: the window closes", (await until(() => closes() === 2, 6000)) && !shown("blocked"));

  // A key is missing
  const none = await outside({ save: { settings: { speaker: "doubao" } }, keys: "delete" });
  await wait(1500);
  const calls = (await counts()).doubao;
  await asked();
  await until(() => shown("blocked"), 4000);
  check("a missing key: says so and doesn't call", /^还没有火山引擎 Key/.test(text("blocked-why")) && (await counts()).doubao === calls && !shown("cancel") && !shown("blocked-call"), [text("blocked-why"), none.query]);
  check("without Jadekaninchen the settings are here", text("blocked-settings") === "去设置");
  await picture("missing-key");
  await outside({ client: true });
  await asked();
  await until(() => text("blocked-settings") === "去 Jadekaninchen 设置", 3000);
  click("blocked-settings");
  await wait(300);
  const { wish } = await outside({});
  check("leads to the page in Jadekaninchen", text("blocked-settings") === "去 Jadekaninchen 设置" && wish === "100000900" && shown("blocked"), wish);
  await outside({ keys: "restore" });
  check("notices the new key", (await until(() => shown("blocked-call"), 4000)) && text("blocked-why") === "已经设置好了。");
  click("blocked-call");
  await connected();
  check("Doubao, too", talking() && (await counts()).doubao > calls);
  await hangUp();

  // Refused
  tell("check-doubao", { refusals: 1 });
  await asked();
  await until(() => shown("blocked"), 9000);
  check("a refused call says why, and offers to call again", /403/.test(text("blocked-why")) && /这次用的 Key 是/.test(text("blocked-why")) && shown("blocked-call") && shown("blocked-copy") && !shown("choose"), text("blocked-why"));
  await picture("refused");

  // Without Jadekaninchen
  await ask("check-memory", "memory", { running: false });
  await asked();
  await until(() => shown("blocked-anyway"), 6000);
  check("without its memory it asks first", /不认得你/.test(text("blocked-why")) && !talking(), text("blocked-why"));
  await picture("no-agent");
  await ask("check-memory", "memory", { running: true });
  click("blocked-call");
  await connected();
  check("and calls when Jadekaninchen is back", talking());
  await hangUp();

  // The settings and dialogs, from Jadekaninchen
  await asked("setup");
  await until(() => shown("choose"), 3000);
  check("the settings instead of a call", shown("choose") && !shown("summary"));
  await asked("import");
  check("the import of a character", await until(() => $("import").open, 3000));
  const openai = (await counts()).openai;
  await asked();
  await wait(500);
  check("an open dialog isn't pushed aside", $("import").open && (await counts()).openai === openai);
  click("import-close");
  await outside({ save: { settings: { speaker: "volcano" } } });
  await asked("voice-test");
  check("the test of a voice", await until(() => $("voice-test").open, 3000));
  click("voice-test-close");

  await checkWaiting({ outside, asked });

  // The user's own voice model loads first
  await outside({ save: { settings: { speaker: "openai", rvc: true } } });
  await wait(1200);
  await asked("rvc");
  check("the voice changer", (await until(() => document.activeElement === $("rvc-on"), 3000)) && shown("rvc"));
  await asked();
  await connected();
  check("a call with the voice changer turned on", talking());
  await hangUp();
  await outside({ save: { settings: { rvc: false } } });
  check("no key in the page", !received.some((m) => m.includes("made-up")));
}
