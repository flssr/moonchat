// Goodbyes, calls without a limit, and what is left to pay them with. Runs with -Auto -Part goodbye.
import { ask, check, click, far, hangUp, microphoneTone, picture, received, set, shown, start, talking, tell, text, toService, until, wait } from "./checks.js";
import { judge } from "./goodbye.js";

const $ = (id) => document.getElementById(id);
const spending = (what = {}) => ask("check-spending", "spending", what);
const me = (delta) => far.send({ type: "session.input_transcript.delta", delta });
const ai = (delta) => far.send({ type: "session.output_transcript.delta", delta });
const counting = (ms = 9000) => until(() => shown("farewell"), ms);
const over = (ms = 9000) => until(() => !$("summary").hidden, ms);
const type = (id, value) => {
  $(id).value = value;
  $(id).dispatchEvent(new Event("change"));
};

const ENDS = ["拜拜", "好的，再见。", "那我先挂了", "那你去休息吧", "你去歇着吧", "行了行了，你休息吧。", "你早点休息吧", "那就先聊到这吧", "我要睡了，晚安", "我先去忙了", "下次再聊", "今天很开心。那我挂了啊，拜拜。", "Okay, goodbye!"];
const GOES_ON = ["我昨天休息了一整天", "你要不要休息一下", "先别挂", "别挂，我还有事要说", "等一下再挂", "晚安用日语怎么说", "你平时睡觉吗", "我昨天很早就睡了", "不要休息，继续说", "那个电影叫再见", "如果我挂了你会难过吗", "你会休息吗？", "我周末去爬山了"];

export async function checkGoodbye() {
  await until(() => shown("start"), 5000);
  check("which words end a call", ENDS.every((s) => judge(s) === "yes"), ENDS.filter((s) => judge(s) !== "yes"));
  check("which don't", GOES_ON.every((s) => judge(s) === "no"), GOES_ON.filter((s) => judge(s) !== "no"));
  await set("greet");

  // ---- GPT-Live ----
  await start();
  check("nothing typed in, nothing claimed", /^已用约 \$0\.0\d\d$/.test(text("left")) && /填 OpenAI 余额/.test(text("left-more")), [text("left"), text("left-more")]);
  for (const words of ["我昨天休息了一整天", "先别挂，你要不要休息一下"]) {
    me(words);
    ai("好呀");
    await wait(3500);
  }
  check("only talking about rest: the call goes on", talking() && !shown("farewell"));
  const asked = (await spending({ goodbye: false })).judged;
  me("我有点困想睡");
  ai("辛苦啦");
  await wait(3500);
  const unsure = await spending({ goodbye: true });
  check("when in doubt a model is asked, and its no counts", unsure.judged === asked + 1 && !shown("farewell") && talking(), unsure.judged - asked);

  me("那你去休息");
  ai("好，");
  me("吧");
  far.voice.gain.value = 0.5; // the farewell is still heard
  ai("那我去歇会儿，回头见。");
  await wait(4500);
  const during = shown("farewell");
  far.voice.gain.value = 0;
  const quiet = performance.now();
  const came = await counting();
  check("the farewell is heard to its end first", !during && came && performance.now() - quiet > 1500, { during, after: Math.round(performance.now() - quiet) });
  await picture("farewell");
  click("stay");
  await wait(6500);
  check("继续通话", talking() && !shown("farewell"));

  me("拜拜");
  ai("拜拜");
  await counting();
  await wait(2500);
  me("等等，还有一件事");
  await wait(300);
  const gone = !shown("farewell");
  ai("你说");
  await wait(6500);
  check("speaking during the countdown: the call goes on", gone && talking() && !shown("farewell"));

  me("好，拜拜");
  ai("拜拜");
  await counting();
  await wait(3000);
  microphoneTone.gain.gain.value = 0.5; // speaking, and not recognised yet
  await wait(4500);
  const waits = talking() && shown("farewell");
  me("对了，明天几点");
  microphoneTone.gain.gain.value = 0;
  await wait(1000);
  check("never in the middle of a word", waits && talking() && !shown("farewell"));

  // Past the old limit. The clock of the page is put forward.
  const { now } = performance;
  performance.now = () => now.call(performance) + 3700_000;
  far.send({ type: "session.usage.updated", usage: { seconds: 3725 } });
  await wait(1500);
  check("no limit of its own: an hour later", talking() && /通话中 6[12]:/.test(text("state")) && text("used") === "OpenAI 记录的时长：62:05", [text("state"), text("used")]);
  performance.now = now;
  far.send({ type: "session.closed", reason: "expired", usage: { seconds: 3726 } });
  await over();
  check("the provider's own limit is called that", text("ended") === "通话结束：到了服务商的单次时长上限", text("ended"));

  // ---- The balance of OpenAI: typed in ----
  click("again");
  type("openai-left", "0.2");
  await until(() => /填的/.test(text("openai-left-about")), 2000);
  await picture("money-openai");
  await start();
  await until(() => shown("notice"), 3000);
  check("what is left, for how long, and that it is an estimate", /^已用约 \$0\.0\d\d · OpenAI 余额约 \$0\.\d\d（估算），约够 [34] 分钟$/.test(text("left")), text("left"));
  check("says once that it won't last, and goes on", /按估算，余额大约还够 [34] 分钟/.test(text("notice")) && talking(), text("notice"));
  await picture("left-openai");
  performance.now = () => now.call(performance) + 60_000;
  await wait(1200);
  me("我先挂了，拜拜");
  ai("拜拜，早点睡。");
  await counting();
  check("the AI's goodbye ends it", (await over()) && text("ended") === "通话结束：道别后结束", text("ended"));
  performance.now = now;
  await wait(500);
  const stored = JSON.parse((await spending()).stored)["1"];
  check("the estimate is taken off once", stored.amount === 0.2 && stored.spent > 0.05 && stored.spent < 0.09 && /^OpenAI 约 \$0\.1[1-5]（估算）$/.test(text("s-left")), [stored, text("s-left")]);
  await picture("summary-goodbye");
  click("again");
  type("openai-left", "");
  check("forgotten again", await until(() => /不提供查询余额/.test(text("openai-left-about")), 2000));

  // ---- Doubao, and the balance of Volcano ----
  await set("type-doubao");
  const doubao = (...say) => tell("check-doubao", { say });
  const hears = (delta) => ({ type: "conversation.item.input_audio_transcription.delta", delta });
  const none = await spending();
  check("without an access key nobody is asked", none.asks === 0 && text("volcano-left") === "没有设置" && !shown("billing-ask"), none);
  const dialog = await spending({ dialog: true });
  check("the dialog asks for both", dialog.problem === "两个都要填", dialog.problem);
  check("signs as Volcano's guide does", dialog.asInTheGuide);
  await spending({ key: true });
  click("billing-ask");
  const found = await until(() => text("volcano-left").startsWith("¥92.50"), 3000);
  const signed = await spending();
  check("asks for the balance, signed", found && signed.signed === signed.asks && signed.asks > 0, [text("volcano-left"), signed]);
  await picture("money-volcano");
  await start();
  await wait(700);
  check("Doubao: what is left and for how long", /^已用约 ¥0\.0\d\d · 火山余额 ¥92\.50（\d\d:\d\d 查的），约够 46[12] 分钟$/.test(text("left")), text("left"));
  await picture("left-doubao");
  await spending({ amount: "70.50" });
  check("asked again during the call", await until(() => text("left").includes("¥70.50"), 5000), text("left"));
  await spending({ mode: "refuse" });
  const refused = await until(() => text("left").includes("没查到"), 5000);
  check("a refusal doesn't disturb the call", refused && talking() && /没有查看余额的权限（403，AccessDenied）/.test(text("left-more")), [text("left"), text("left-more")]);
  await spending({ mode: "junk" });
  check("nor does nonsense", await until(() => /没有给出余额/.test(text("left-more")), 5000) && talking(), text("left-more"));
  await spending({ mode: "hang" });
  doubao(hears("你先去休息吧"), { type: "response.created" }, { type: "response.output_text.delta", delta: "好，那我去歇啦，拜拜。" }, { seconds: 4 });
  await wait(3500);
  const early = shown("farewell");
  const comes = await counting();
  check("Doubao: also after its farewell, while a balance hangs", !early && comes && (await over()) && text("ended") === "通话结束：道别后结束", [early, comes, text("ended")]);
  check("a balance that hangs is given up", await until(() => /没查到/.test(text("s-left")), 14000), text("s-left"));

  click("again");
  await start();
  doubao(hears("我有点困想睡"), { type: "response.created" }, { type: "response.output_text.delta", delta: "辛苦啦" });
  const before = (await spending({ mode: "ok" })).judged;
  await wait(4000);
  check("Doubao: in doubt the call goes on, and OpenAI isn't asked", talking() && !shown("farewell") && (await spending()).judged === before);
  await hangUp();
  check("by hand it still says so", text("ended") === "通话结束：已挂断", text("ended"));

  // ---- GPT-Live with Volcano's voice: both ----
  click("again");
  await set("type-volcano");
  type("openai-left", "4");
  await until(() => /填的/.test(text("openai-left-about")), 2000);
  await start();
  await until(() => text("left").includes("火山余额"), 5000);
  check("both balances", /\+ ¥0\.000 · OpenAI 余额约 \$[34]\.\d\d（估算） · 火山余额 ¥70\.50（.*），约够 (7\d|80) 分钟$/.test(text("left")), text("left"));
  await picture("left-both");
  me("拜拜");
  ai("好的，那我们下次再聊，拜拜。");
  await wait(1500);
  const soon = shown("farewell");
  check("Volcano's voice: also after its farewell", !soon && (await counting(15000)) && (await over()) && text("ended") === "通话结束：道别后结束", [soon, text("ended")]);
  click("again");
  type("openai-left", "");
  const last = await spending({ key: false });
  check("the AI is told how a call ends", last.toldEnding);
  check("no access key in the page or a file", !last.leaked && !received.some((m) => /AKLT|made-up-secret/.test(m)));
  check("without the access key as before", await until(() => text("volcano-left") === "没有设置", 2000));
  check("the service was closed each time", toService.filter((e) => e.type === "session.close").length >= 2);
}
