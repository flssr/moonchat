// Changes GPT-Live's voice with the user's own RVC model on this computer. The native host talks to the program that
// does it (host/VoiceChanger.cs): this page hands over the voice in packets and gets it back in blocks.
import { tellHost } from "./host.js";
import { describeDelays, PcmPlayer } from "./pcm.js";

const RATE = 16000;
const PACKET = 320; // samples, see microphone-worklet.js
const BYTES_PER_MS = 48; // of the converted sound
const QUIET = 300; // of 32768
const PAUSE_MS = 500; // longer than the usual delay, so that no word is heard twice when the voice changes
const LATE_MS = 1000;
const STALLED_MS = 2000;
const AHEAD_S = 0.15;

const loudest = (samples) => samples.reduce((most, v) => Math.max(most, Math.abs(v)), 0);

export class VoiceChanger {
  /** Events: ready(stream) with the changed voice, failed(reason), figures(text). latency: ms the conversion holds back. */
  constructor(stream, { name, latency }, silent, events) {
    Object.assign(this, { stream, name, latency, events });
    this.player = new PcmPlayer(silent);
    this.sent = []; // when each packet was handed over
    this.delays = [];
    this.active = false;
    this.loudAt = 0;
  }

  async start() {
    this.input = new AudioContext({ sampleRate: RATE });
    await this.input.audioWorklet.addModule("./microphone-worklet.js");
    if (this.closed) return;
    const packets = new AudioWorkletNode(this.input, "packets");
    packets.port.onmessage = ({ data }) => this.#onPacket(data);
    // Connected to the speakers only so that it runs. It puts out silence.
    this.input.createMediaStreamSource(this.stream).connect(packets).connect(this.input.destination);
  }

  #onPacket(samples) {
    if (this.closed) return;
    const now = performance.now();
    this.blockAt ??= now;
    if (now - this.blockAt > STALLED_MS) return this.fail("变声停了");
    if (loudest(samples) > QUIET) this.loudAt = now;
    this.sent.push(now);
    tellHost("rvc-sound", { audio: new Uint8Array(samples.buffer).toBase64() });
  }

  /** end: how many samples of the voice went into it and all before. */
  onAudio({ end, audio }) {
    const now = performance.now();
    this.blockAt = now;
    if (!this.active) {
      if (now - this.loudAt < PAUSE_MS) return;
      this.active = true;
      this.events.ready(this.player.stream);
    }
    const bytes = Uint8Array.fromBase64(audio);
    // After a hiccup, what waits to be played is made shorter in a pause.
    if (this.player.ahead > AHEAD_S && loudest(new Int16Array(bytes.buffer)) < QUIET) return;
    const packet = Math.ceil(end / PACKET);
    const handedOver = this.sent[packet - 1] - ((packet * PACKET - end) / RATE) * 1000;
    this.player.play(audio);
    // The end of this block is played when all that waits has been. It lags behind its input by the latency.
    const delay = Math.round(now + this.player.ahead * 1000 - handedOver + this.latency);
    this.delays.push(delay);
    if (delay > LATE_MS) this.fail(`变声跟不上，晚了 ${delay} 毫秒`);
    else if (this.delays.length % 12 === 1) this.events.figures(`变声：比原声晚 ${delay} 毫秒`);
  }

  fail(reason) {
    if (this.closed) return;
    this.reason = reason;
    this.events.failed(reason);
  }

  summary() {
    const delays = this.delays.length ? `比原声晚 ${describeDelays(this.delays)}` : "没有用上";
    return [`变声（${this.name}）：${delays}${this.reason ? `；后来改回原声：${this.reason}` : ""}`];
  }

  close() {
    this.closed = true;
    tellHost("rvc-close");
    this.input?.close();
    this.player.close();
  }
}
