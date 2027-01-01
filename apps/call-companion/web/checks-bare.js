// A fresh copy has no characters: the page says so, and a call goes on with a plain portrait. Runs with -Auto -Part bare.
import { check, click, picture, shown, text, until, wait } from "./checks.js";

const $ = (id) => document.getElementById(id);

export async function checkBare() {
  await until(() => shown("start") && !$("start").disabled, 5000);
  check("says what to do, and offers no character", shown("no-characters") && text("no-characters").includes("fetch-characters.cmd") && ![...$("character").children].some((label) => label.checkVisibility()) && $("try-open").disabled, text("no-characters"));
  await picture("bare-chooser");
  click("start");
  const portrait = await until(() => shown("still") && $("portrait").querySelector("img").naturalWidth > 0, 3000);
  check("a plain portrait while calling", portrait);
  const connected = await until(() => shown("incall") && !text("problem"), 15000);
  await until(() => text("notice"), 6000);
  check("the call connects and says why nothing moves", connected && /还没有下载角色/.test(text("notice")), [text("state"), text("notice"), text("problem")]);
  await picture("bare-call");
  click("hangup");
  check("and ends as usual", await until(() => shown("summary"), 7000));
  await wait(300);
}
