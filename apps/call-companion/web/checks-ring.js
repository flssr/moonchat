// The call after the user has answered a ringing AI. Runs with -Auto -Part ring, started by the ring window itself, which
// host/ring-check.mjs lets Jadekaninchen's real daemon open.
import { check, click, far, hangUp, picture, shown, talking, text, toService, until, wait, waiting } from "./checks.js";

const greetings = () => toService.filter((e) => e.type === "session.commentary.append" && e.delegation_id === null).map((e) => e.content);

async function talk(user, ai) {
  far.send({ type: "session.input_transcript.delta", delta: user });
  far.send({ type: "session.output_transcript.delta", delta: ai });
  await wait(300);
}

export async function checkRing() {
  let sounded = false;
  check("answered: calls at once", await until(() => { sounded ||= waiting.playing; return talking(); }, 25000));
  check("no waiting tone when the AI is the one who called", !sounded);
  check("the AI opens with its reason", await until(() => greetings().some((g) => /想听听你面试的结果/.test(g)), 4000), greetings());
  await picture("answered");
  await talk("面试过了", "太好了");
  await hangUp();
  await until(() => shown("note-drop"), 6000);
  const before = greetings().length;
  click("again");
  await until(talking, 25000);
  await until(() => greetings().length > before, 4000);
  check("the user's own call after it greets as usual", greetings().length > before && !/面试的结果/.test(greetings().at(-1)), greetings().at(-1));
  await talk("窗口关掉也要记得", "记住了");
  await wait(9000); // ring-check.mjs lets it ring now, which mustn't show
}
