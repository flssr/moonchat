// What the user hears after dialling, until the call is connected. It only goes to the speakers, never into the call. As
// the microphone would still pick it up from there, the microphone sends silence for as long as it plays.
const FADE_IN_S = 0.4;
const FADE_OUT_S = 0.25;

/** As in host/RingTone.cs. */
export const level = (volume) => (Math.min(100, Math.max(0, volume)) / 100) ** 2;

export class WaitingTone {
  /** silent: goes the same way but isn't heard, for the unattended check. */
  constructor(silent) {
    this.silent = silent;
    this.name = ""; // of the file that plays
    this.failed = "";
  }

  get playing() { return Boolean(this.name); }

  /** wait: the style, one of the files in ../sounds, or "off". */
  start({ wait, volume }) {
    if (this.playing || wait === "off") return;
    this.name = `${wait}-wait`;
    this.failed = "";
    this.microphone = null;
    const context = (this.context = new AudioContext({ sampleRate: 44100 })); // that of the files: converted, the loop would have a seam
    this.gain = new GainNode(context, { gain: 0 });
    this.meter = new AnalyserNode(context, { fftSize: 8192 });
    this.gain.connect(this.meter);
    if (!this.silent) this.gain.connect(context.destination);
    this.#play(context, level(volume)).catch((error) => { this.failed = error.message; }); // the call matters more
  }

  async #play(context, volume) {
    const file = await (await fetch(`https://sounds.example/${this.name}.wav`)).arrayBuffer();
    const buffer = await context.decodeAudioData(file);
    if (this.context !== context) return;
    const source = new AudioBufferSourceNode(context, { buffer, loop: true });
    source.connect(this.gain);
    source.start();
    this.gain.gain.linearRampToValueAtTime(0, context.currentTime);
    this.gain.gain.linearRampToValueAtTime(volume, context.currentTime + FADE_IN_S);
  }

  /** The microphone of the call that is being made. */
  hush(stream) {
    if (!this.playing) return;
    this.microphone = stream;
    for (const track of stream.getAudioTracks()) track.enabled = false;
  }

  /** goesOn: whether to open the microphone, asked when nothing of the tone is heard any more. */
  async stop(goesOn) {
    if (!this.playing) return;
    const { context, gain, microphone } = this;
    this.name = "";
    this.context = null;
    const now = context.currentTime;
    gain.gain.cancelAndHoldAtTime(now);
    gain.gain.linearRampToValueAtTime(0, now + FADE_OUT_S);
    await new Promise((resolve) => setTimeout(resolve, FADE_OUT_S * 1000 + 30));
    context.close();
    if (microphone && goesOn?.()) for (const track of microphone.getAudioTracks()) track.enabled = true;
  }
}
