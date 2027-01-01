// One call with Doubao Seed-Realtime, which listens, sees, thinks and speaks. The native host holds the key and the
// connection (host/DoubaoCall.cs). The services for voice calls only, such as Gemini, use it too: host/RealtimeCall.cs gives
// their events the names of Doubao's. Same interface as LiveCall. When to play and when to stop follows only the
// response.* events, as docs.volcengine.com/docs/doubao-voice/seedrealtime asks.
import { onHostMessage, tellHost } from "./host.js";
import { FirstWords } from "./first-words.js";
import { PcmPlayer } from "./pcm.js";
import { ReplyTimes } from "./reply-times.js";

const CLOSE_WAIT_MS = 5000;
const PICTURE_PACKETS = 25; // a picture every 25 packets of 20 ms: 2 a second, the most Doubao takes
const SHORT_SIDE = 720;
const PICTURE_BYTES = 100_000;
const FLOWS_MS = 2000;
const SILENT_MS = 10000; // no voice this long after the user has finished: said so

export class DoubaoCall {
  constructor(events, { microphone, silent }, companion, { ai = "豆包", company = "火山引擎", answersGreeting = false } = {}) {
    // answersGreeting: a greeting comes like any other answer, with its text.
    Object.assign(this, { events, microphone, silent, ai, company, answersGreeting });
    this.hello = companion?.greeting;
    this.greeting = ""; // "asked" for, or "speaking" and not answered yet
    this.heardWords = "";
    this.first = new FirstWords();
    this.ended = false;
    this.canSee = false; // also: connected
    this.characters = 0;
    this.muted = false;
    this.speaking = false;
    this.packets = 0;
    this.times = answersGreeting ? new ReplyTimes(ai, "") : new ReplyTimes();
    this.link = null; // how long the connection took, from the native window
    this.used = { audio: 0, video: 0 }; // ms, as counted by Doubao
    this.problems = [];
  }

  async start() {
    try {
      const connected = new Promise((resolve, reject) => Object.assign(this, { connected: resolve, failStart: reject }));
      connected.catch(() => {}); // while the microphone is being opened. Awaited below
      const flowing = new Promise((resolve) => { this.flows = resolve; });
      this.player = new PcmPlayer(this.silent, true, true);
      this.events.voice(this.player.stream);
      this.stopListening = onHostMessage((message) => {
        if (message.type === "doubao-event") this.#handle(message.event);
        else if (message.type === "doubao-failed") this.#fail(message.error);
      });
      tellHost("doubao-start"); // both take a while, so they go at the same time
      this.mic = await this.microphone();
      if (this.ended) return this.#release();
      this.events.mark("microphone");
      await this.#listen();
      if (this.ended) return;
      await connected;
      if (this.ended) return;
      // Only now somebody is listening.
      if (!(await Promise.race([flowing.then(() => true), new Promise((resolve) => setTimeout(resolve, FLOWS_MS, false))]))) this.events.notice("麦克风还没有送来声音，请检查它有没有被别的程序占用");
      this.events.phase("正在听");
      if (this.muted) this.setMuted(true);
    } catch (error) {
      if (this.ended) return;
      this.#finish("failed");
      throw error;
    }
  }

  release() {
    this.player.release();
    this.times.released();
    this.released = true;
    if (this.sounded) this.events.mark("heard", 50);
  }

  setMuted(muted) {
    this.muted = muted;
    if (muted) this.first.clear();
    if (this.canSee) tellHost("doubao-mute", { muted });
  }

  async shareVideo(track) {
    this.reader?.cancel().catch(() => {});
    this.frame?.close();
    this.reader = this.frame = null;
    if (!track || this.ended) return;
    const reader = (this.reader = new MediaStreamTrackProcessor({ track }).readable.getReader());
    this.#keepLatest(reader).catch((e) => this.events.notice(`读取画面失败：${e.message}`));
  }

  hangUp() {
    if (this.ended || this.closing) return;
    this.closing = true;
    this.player?.stop();
    clearTimeout(this.waiting);
    this.shareVideo(null);
    if (!this.canSee) return this.#finish("cancelled");
    tellHost("doubao-close");
    setTimeout(() => this.#finish("close_unconfirmed"), CLOSE_WAIT_MS);
  }

  async #listen() {
    this.input = new AudioContext({ sampleRate: 16000 });
    await this.input.audioWorklet.addModule("./microphone-worklet.js");
    if (this.ended) return;
    const packets = new AudioWorkletNode(this.input, "packets");
    packets.port.onmessage = ({ data }) => this.#onPacket(data);
    // Connected to the speakers only so that it runs. It puts out silence.
    this.input.createMediaStreamSource(this.mic).connect(packets).connect(this.input.destination);
  }

  // The packets are also the clock for the pictures: timers slow down while the window is covered.
  #onPacket(samples) {
    if (this.closing || this.ended) return;
    this.flows();
    if (!this.muted) this.times.packet(samples);
    if (!this.canSee) {
      if (!this.muted) this.first.hold(samples);
      return;
    }
    if (!this.muted) {
      this.events.mark("sent");
      tellHost("doubao-sound", { audio: new Uint8Array(this.first.next(samples).buffer).toBase64() });
    }
    if (++this.packets % PICTURE_PACKETS === 0) this.#sendPicture().catch((e) => this.events.notice(`发送画面失败：${e.message}`));
  }

  async #keepLatest(reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) return;
      if (this.reader !== reader) return value.close();
      this.frame?.close();
      this.frame = value;
      this.fresh = true;
    }
  }

  // A shared screen only delivers a frame when something changes. A still one is repeated once a second.
  async #sendPicture() {
    if (!this.frame || this.drawing || (!this.fresh && !(this.skipped = !this.skipped))) return;
    const { reader, frame } = this;
    const scale = Math.min(1, SHORT_SIDE / Math.min(frame.displayWidth, frame.displayHeight));
    const canvas = new OffscreenCanvas(Math.round(frame.displayWidth * scale), Math.round(frame.displayHeight * scale));
    canvas.getContext("2d").drawImage(frame, 0, 0, canvas.width, canvas.height);
    this.fresh = this.skipped = false;
    this.drawing = true;
    try {
      let jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.75 });
      if (jpeg.size > PICTURE_BYTES) jpeg = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.65 });
      const image = new Uint8Array(await jpeg.arrayBuffer()).toBase64();
      if (this.reader === reader && !this.ended) tellHost("doubao-picture", { image }); // still shared
    } finally {
      this.drawing = false;
    }
  }

  #handle(event) {
    switch (event.type) {
      case "session.created":
        this.canSee = true;
        this.events.mark("session");
        // Who is already speaking gets an answer instead of a greeting. The docs take a greeting only as the first turn.
        if (!this.first.begin() && this.hello) {
          if (!this.answersGreeting) this.greeting = "asked";
          tellHost("doubao-greet", { text: this.hello });
        }
        this.connected();
        break;
      case "session.closed": this.#finish(this.closing ? "close_requested" : "remote_hangup"); break;
      case "response.created":
        this.answered = true;
        if (!this.sounded || this.greeting !== "asked") this.events.phase("正在想");
        if (this.greeting === "speaking") this.greeting = "";
        this.player.stop(); // a new answer replaces what is left of the last one
        this.events.cut();
        this.speaking = !this.closing;
        this.times.created();
        this.player.begin();
        break;
      case "response.output_audio.started":
        if (this.greeting === "asked") this.#greets();
        break;
      case "response.canceled":
        this.greeting = "";
        this.events.phase("正在听");
        this.speaking = false;
        this.player.stop();
        this.events.cut();
        break;
      case "response.output_audio.delta":
        if (this.greeting === "asked") this.#greets();
        if (!this.speaking) break;
        clearTimeout(this.waiting);
        this.events.phase("");
        if (!this.sounded) {
          this.sounded = true;
          if (this.greeting) this.events.mark("greeted");
          if (this.released) this.events.mark("heard", this.player.wait * 1000);
        }
        if (!this.greeting) this.events.mark("answered");
        if (this.times.sound(this.player.wait) && this.times.last()) this.events.figures(this.times.last());
        this.player.play(event.delta);
        break;
      case "response.output_text.delta":
        // The docs show a greeting without its text. Text after response.created is an answer.
        if (this.greeting === "asked") this.speaking ? (this.greeting = "") : this.#greets();
        if (!this.speaking || this.greeting) break;
        this.times.text();
        this.events.caption("AI", event.delta);
        break;
      case "conversation.item.input_audio_transcription.delta":
        this.understood = true;
        this.answered = false;
        this.events.mark("understood");
        this.#speaksOver(event.delta);
        this.events.caption("我", event.delta);
        break;
      case "conversation.item.input_audio_transcription.completed":
        this.times.recognized();
        clearTimeout(this.waiting);
        if (this.answered) break; // it may come after the answer has begun
        this.events.phase("正在想");
        this.waiting = setTimeout(() => this.#report(`第 4 步，出声：${this.ai}听到你说完了，但 10 秒没有声音`), SILENT_MS);
        break;
      case "response.done": {
        const used = event.response?.usage?.duration_details;
        this.used.audio += used?.audio_duration_ms ?? 0;
        this.used.video += used?.vision_duration_ms ?? 0;
        break;
      }
      case "timing": this.link = { ...this.link, ...event }; break;
      case "error": this.#report(event.message); break;
    }
  }

  /** The greeting comes without response.created, and the text is what was asked for. */
  #greets() {
    this.greeting = "speaking";
    this.speaking = !this.closing;
    this.player.begin();
    this.events.caption("AI", this.hello);
  }

  // For answers the service says when to stop. For a greeting the docs don't promise it.
  #speaksOver(words) {
    if (!this.greeting) return;
    this.heardWords += words;
    if (this.heardWords.trim().length < 2) return;
    if (this.greeting === "speaking") {
      this.speaking = false;
      this.player.stop();
      this.events.cut();
    }
    this.greeting = "";
    this.events.phase("正在听");
  }

  #report(problem) {
    this.problems.push(problem);
    this.events.notice(problem);
  }

  #fail(problem) {
    if (!this.canSee) return this.failStart(new Error(problem));
    this.#report(problem);
    this.#finish("connection_lost");
  }

  #release() {
    for (const track of this.mic?.getTracks() ?? []) track.stop();
    this.stopListening?.();
    clearTimeout(this.waiting);
    this.input?.close();
    this.player?.close();
  }

  #finish(reason) {
    if (this.ended) return;
    this.shareVideo(null);
    this.ended = true;
    this.failStart?.(new Error("通话已结束"));
    this.#release();
    const lines = [...this.problems];
    if (this.canSee && !this.understood) lines.push(`${this.ai}这次没有识别到你说话`);
    const { audio, video } = this.used;
    if (audio || video) lines.push(`${this.ai}返回的用量：语音 ${(audio / 1000).toFixed(1)} 秒，画面 ${(video / 1000).toFixed(1)} 秒`);
    lines.push(...this.times.lines());
    const { connect, session, characters, queued } = this.link ?? {};
    const details = this.canSee ? [`连接${this.company} ${connect} 毫秒，建立会话 ${session} 毫秒，说明 ${characters} 字，声音在本机排队最久 ${queued ?? "未知"} 毫秒`, this.first.details(), ...this.times.details(), ...this.player.arrivals.details()] : [];
    this.events.end({ reason, lines, details, gaps: this.player?.gaps });
  }
}
