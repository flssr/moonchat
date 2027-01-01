// GPT-Live's own voice from before it may be heard. Volcano's and Doubao's come as data and simply wait in PcmPlayer.
export class HeldVoice {
  /** Before the call connects: the voice that comes while this loads would be lost. */
  constructor() {
    this.context = new AudioContext();
    this.loaded = this.context.audioWorklet.addModule("./hold-worklet.js");
    this.loaded.catch(() => {}); // start() says so
  }

  async start(stream, silent) {
    await this.loaded;
    if (this.closed) return;
    this.node = new AudioWorkletNode(this.context, "hold");
    this.out = this.context.createMediaStreamDestination();
    this.stream = this.out.stream; // for the mouth
    this.context.createMediaStreamSource(stream).connect(this.node).connect(this.out);
    if (!silent) this.node.connect(this.context.destination);
    this.over = new Promise((resolve) => { this.node.port.onmessage = resolve; });
  }

  /** Plays what was kept. Resolves in a pause of the voice, when nothing is late any more. */
  async play() {
    this.node.port.postMessage("play");
    await this.over;
  }

  close() {
    this.closed = true;
    if (this.context?.state !== "closed") this.context?.close();
  }
}
