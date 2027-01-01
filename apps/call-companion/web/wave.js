// The wave under the portrait in a voice call: one group of curves for the AI, one for the user, each as high as what is
// heard at that moment. Nothing is recorded. In a voice call it also stands in for the mouth, whose level tells when the AI is silent.
const BANDS = [[80, 400], [400, 1500], [1500, 5000]]; // Hz, one curve each
const SHAPES = [{ waves: 1.6, speed: 2.1, alpha: 0.9 }, { waves: 2.7, speed: -2.8, alpha: 0.5 }, { waves: 4.1, speed: 3.7, alpha: 0.3 }];
const LOWEST = 0.004; // of 1: quieter is no voice
const FRESH_MS = 15;

class Voice {
  constructor(context, stream) {
    this.source = context.createMediaStreamSource(stream);
    this.analyser = context.createAnalyser();
    this.analyser.fftSize = 1024;
    this.analyser.smoothingTimeConstant = 0.6;
    this.source.connect(this.analyser);
    this.samples = new Float32Array(this.analyser.fftSize);
    this.spectrum = new Uint8Array(this.analyser.frequencyBinCount);
    this.hz = context.sampleRate / this.analyser.fftSize;
    this.peak = 0.05;
    this.level = 0;
    this.heights = BANDS.map(() => 0);
    this.at = 0;
  }

  /** Measured when asked for, because nothing is drawn while the window is covered. */
  read(now = performance.now()) {
    const passed = Math.min(0.2, (now - this.at) / 1000);
    if (now - this.at < FRESH_MS) return this.level;
    this.at = now;
    this.analyser.getFloatTimeDomainData(this.samples);
    const loud = Math.sqrt(this.samples.reduce((sum, v) => sum + v * v, 0) / this.samples.length);
    this.peak = Math.max(loud, 0.03, this.peak * Math.exp(-passed / 4)); // a quiet voice still moves the wave
    const now01 = loud < LOWEST ? 0 : loud / this.peak;
    this.level += (now01 - this.level) * Math.min(1, passed * (now01 > this.level ? 30 : 12));
    if (this.level < 0.01) this.level = 0;
    return this.level;
  }

  /** How high each curve is, 0 to 1. */
  bands() {
    this.analyser.getByteFrequencyData(this.spectrum);
    BANDS.forEach(([low, high], i) => {
      const part = this.spectrum.subarray(Math.floor(low / this.hz), Math.ceil(high / this.hz));
      const strength = part.reduce((sum, v) => sum + v, 0) / part.length / 255;
      this.heights[i] = this.level * (0.35 + 0.65 * strength);
    });
    return this.heights;
  }

  close() { this.source.disconnect(); }
}

export class Wave {
  constructor(canvas) {
    this.canvas = canvas;
    this.still = matchMedia("(prefers-reduced-motion: reduce)");
  }

  #voice(name, stream) {
    this.context ??= new AudioContext();
    this[name]?.close();
    this[name] = new Voice(this.context, stream);
  }

  /** The AI's voice, and the user's. */
  hear(stream) { this.#voice("ai", stream); }
  listen(stream) { this.#voice("me", stream); }

  /** How loud the AI is, 0 to 1. */
  get level() { return this.ai?.read() ?? 0; }

  show() {
    if (this.drawing) return;
    this.drawing = true;
    const { accent, green, line } = Object.fromEntries(["accent", "green", "line"].map((n) => [n, getComputedStyle(this.canvas).getPropertyValue(`--${n}`)]));
    const frame = (now) => {
      if (!this.drawing) return;
      requestAnimationFrame(frame);
      this.#draw(now, accent, green, line);
    };
    requestAnimationFrame(frame);
  }

  #draw(now, accent, green, line) {
    const { canvas } = this;
    const [width, height] = [canvas.clientWidth, canvas.clientHeight];
    const ratio = devicePixelRatio;
    if (canvas.width !== Math.round(width * ratio)) canvas.width = Math.round(width * ratio);
    if (canvas.height !== Math.round(height * ratio)) canvas.height = Math.round(height * ratio);
    const context = canvas.getContext("2d");
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, width, height);
    context.lineCap = "round";
    const curve = (colour, alpha, thick, y) => {
      context.strokeStyle = colour;
      context.globalAlpha = alpha;
      context.lineWidth = thick;
      context.beginPath();
      for (let x = 0; x <= width; x += 2) context.lineTo(x, height / 2 + y(x / width));
      context.stroke();
    };
    curve(line, 1, 2, () => 0);
    for (const [voice, colour] of [[this.me, green], [this.ai, accent]]) {
      if (!voice?.read(now)) continue;
      const heights = voice.bands();
      SHAPES.forEach(({ waves, speed, alpha }, i) => {
        const phase = this.still.matches ? 0 : (now / 1000) * speed;
        const high = heights[i] * (height / 2 - 3);
        // Flat at both ends.
        curve(colour, alpha, i ? 2 : 3, (at) => high * Math.sin(Math.PI * at) ** 2 * Math.sin(2 * Math.PI * waves * at + phase));
      });
    }
  }

  stop() {
    this.drawing = false;
    this.ai?.close();
    this.me?.close();
    this.ai = this.me = null;
    this.context?.close();
    this.context = null;
  }
}
