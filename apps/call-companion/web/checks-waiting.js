// The tone the user hears while calling. Part of checks-dial.js.
import { check, click, counts, hangUp, microphoneTone, shown, talking, tell, until, wait, waiting } from "./checks.js";

function loudest(meter) {
  const heard = new Float32Array(meter.fftSize);
  meter.getFloatTimeDomainData(heard);
  return Math.max(...heard.map(Math.abs));
}
const microphoneOpen = () => microphoneTone.stream.getAudioTracks()[0].enabled;

export async function checkWaiting({ outside, asked }) {
  const change = async (sounds) => { await outside({ sounds: JSON.stringify(sounds) }); await wait(1500); };
  // The file is there since before this window opened: pixel, as loud as it gets.
  await outside({ save: { settings: { speaker: "doubao" } } });
  await wait(1500);
  tell("check-doubao", { late: 3000, greets: 0 });
  const before = (await counts()).loud;
  await asked();
  await until(() => waiting.playing, 4000);
  const { name, meter } = waiting;
  await until(() => waiting.microphone, 3000);
  microphoneTone.gain.gain.value = 0.5; // as if the microphone picked it up
  let most = 0;
  for (let i = 0; i < 12; i++) { await wait(100); most = Math.max(most, loudest(meter)); }
  check("the waiting tone plays in the chosen style", name === "pixel-wait" && most > 0.1 && !waiting.failed && shown("cancel") && !talking(), [name, most, waiting.failed]);
  check("the microphone is closed meanwhile", !microphoneOpen());
  await until(() => !waiting.playing, 5000);
  await until(talking, 5000);
  const kept = (await counts()).loud - before; // the microphone is open again now
  await wait(300);
  check("it ends when connected", loudest(meter) < 0.02, loudest(meter));
  check("nothing from before is sent to Doubao", kept < 15, kept);
  await wait(400);
  check("then the microphone is open", microphoneOpen() && (await counts()).loud > before);
  microphoneTone.gain.gain.value = 0;
  await hangUp();

  tell("check-doubao", { late: 3000 });
  await change({ wait: "pixel", volume: 30 });
  await asked();
  await until(() => waiting.playing, 4000);
  const second = waiting.meter;
  let quiet = 0;
  for (let i = 0; i < 12; i++) { await wait(100); quiet = Math.max(quiet, loudest(second)); }
  click("cancel");
  await wait(350);
  check("quieter by the volume, and cancelling ends it", quiet > 0.005 && quiet < most * 0.2 && !waiting.playing && loudest(second) < 0.01, [quiet, loudest(second)]);
  await wait(1500);

  await change({ wait: "off" });
  await asked();
  await until(() => shown("cancel"), 4000);
  await wait(1000);
  check("turned off: silent, and the microphone is open from the start", !waiting.playing && microphoneOpen());
  tell("check-doubao", { late: 0 });
  click("cancel");
  await wait(1500);
  await outside({ sounds: '{"wait":"pix' });
  await wait(1500);
  await asked();
  await until(() => waiting.playing, 4000);
  check("a damaged file: the usual sound", waiting.name === "bounce-wait", waiting.name);
  click("cancel");
  await wait(1500);
}
