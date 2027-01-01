// The character's face during a call: it listens, thinks, and shows what the AI's own words say. No model is asked, a few
// local rules decide. Works on top of the player's idle motion, blinks and lip sync and never writes the mouth's opening.

const SPECIAL_EVERY_MS = 25000;
const SPECIAL_MS = 5000; // it lasts at most this long
const SOUND = 0.08; // the mouth's level that counts as voice
const PAUSE_MS = 700; // a shorter one belongs to the sentence
const USER_PAUSE_MS = 700; // the user has finished, as far as can be told from the transcript
const LONGEST_THOUGHT_MS = 8000;
const CALM_MS = 5000;
const AFTER_MS = 1200; // back to calm this long after the last word
const CHARACTERS_PER_S = 5.5; // spoken. The text may be far ahead of the sound.
const SEEN_AT_ONCE = 14; // characters of a sentence that is read before it is spoken

// How often things may change, and how strong they are.
const AMOUNTS = {
  natural: { strength: 1, holdMs: 1600, moveMs: 4500, nodMs: [3500, 6500] },
  less: { strength: 0.6, holdMs: 4000, moveMs: 12000, nodMs: [9000, 15000] },
};

// eye: share of the opening that stays. brow: up or down, one number or [left, right]. smile: mouth corners. gaze: [right,
// up]. head: degrees [turn, up, tilt]. patch: [expression of the model, weight], and vrm: the same for a VRM, which has other
// names. A model without it shows the rest. move: a short one of the player's.
// The models' "puffed" isn't used: it is a fixed mouth, which couldn't talk.
export const FACES = {
  calm: { label: "平静" },
  light: { label: "微笑", smile: 0.45, eye: 0.92, patch: ["shy", 0.3], vrm: ["relaxed", 0.4], head: [0, 0, 2] },
  happy: { label: "开心", smile: 1, eye: 0.72, brow: 0.5, patch: ["shy", 0.6], vrm: ["happy", 0.6], head: [0, 3, 5], move: "perk" },
  excited: { label: "惊喜", patch: ["starry_eyes", 1], vrm: ["happy", 0.7], brow: 0.8, head: [0, 4, 0], move: "bounce" },
  shy: { label: "害羞", patch: ["shy", 1], vrm: ["relaxed", 0.6], eye: 0.8, gaze: [0.45, -0.45], head: [6, -7, -4], move: "shy" },
  surprised: { label: "惊讶", vrm: ["surprised", 0.6], brow: 1, head: [0, 6, 0], move: "startle" },
  comfort: { label: "关心", smile: 0.12, eye: 0.88, brow: 0.35, patch: ["shy", 0.15], vrm: ["sad", 0.25], head: [2, -4, 5] },
  sad: { label: "难过", vrm: ["sad", 0.7], eye: 0.6, brow: -0.7, gaze: [-0.2, -0.6], head: [-3, -9, 4], move: "downcast" },
  angry: { label: "生气", vrm: ["angry", 0.7], eye: 0.62, brow: -1, head: [0, -5, 0], move: "huff" },
  proud: { label: "得意", vrm: ["relaxed", 0.7], smile: 0.8, eye: 0.7, brow: [0.8, 0], gaze: [0.25, 0], head: [-7, 8, -3], move: "smug" },
  think: { label: "思考", brow: 0.4, gaze: [0.5, 0.5], head: [5, 4, 5], move: "ponder" },
};

// The first that fits a sentence. The ones above keep the ones below from misreading: 不开心 is not happy.
const RULES = [
  ["comfort", /(别|不要|不用|不必)(再|太)?(难过|伤心|生气|担心|害怕|着急|自责)|辛苦(你)?了|不容易|慢慢来|慢慢说|没事的|没关系的|会好的|会过去的|陪着你|陪你(待|坐|聊)|我在(这|呢|听)|抱抱|心疼|don't (be sad|worry|cry|be angry)|i'm here|take your time|that sounds (hard|tough)|it'll be (ok|fine|all right)/i],
  ["shy", /害羞|不好意思|脸红|别夸|夸我|过奖|shy|blush|embarrass|flatter/i],
  ["sad", /不开心|不高兴|不太开心|难过|伤心|可惜|遗憾|抱歉|对不起|唉|\bsad\b|sorry|unfortunately|\bpity\b/i],
  ["angry", /生气|气死|讨厌|过分|可恶|哼|\bangry\b|annoy|\bmad\b/i],
  ["excited", /太棒|太好了|好厉害|太厉害|好耶|amazing|awesome|fantastic|incredible/i],
  ["surprised", /真的吗|真的假的|居然|竟然|没想到|天哪|天啊|哇|咦|\bwow\b|no way|oh my|surpris|really\?/i],
  ["think", /想一想|想想|让我想|不太确定|说不定|let me think|\bhmm|not sure|perhaps/i],
  ["proud", /包在我|交给我|小菜一碟|难不倒我|我最拿手|leave it to me|piece of cake/i],
  ["happy", /哈哈|嘻嘻|嘿嘿|开心|高兴|喜欢|恭喜|欢迎|好玩|有趣|haha|happy|\bglad\b|\blove\b|congrat|\bfun\b/i],
  ["light", /你好|谢谢|晚安|早上好|加油|当然|没问题|[～~]|\b(hello|hi|thanks|thank you|of course|sure)\b/i],
];

/** The name in FACES for one sentence. */
export function moodOf(sentence) {
  return RULES.find(([, words]) => words.test(sentence))?.[0] ?? "calm";
}

const TONES = { comfort: "gentle", sad: "gentle", happy: "cheerful", excited: "cheerful" };

/** How a sentence of the AI should sound, for a voice that only gets its text. "" for no particular way. */
export const toneOf = (sentence) => TONES[moodOf(sentence)] ?? "";

const clamp = (value, low, high) => Math.min(high, Math.max(low, value));

/**
 * A character's own expression, from the numbers in its pack.json. What the player has no counterpart for is left out:
 * ParamBrowLAngle, ParamBrowRAngle, ParamMouthPress, ParamMouthX, eyes opened further than 1, and ParamMouthOpenY,
 * which belongs to the lip sync.
 */
export function specialFace({ nameZh, params: p }) {
  return {
    label: nameZh,
    eye: clamp(((p.ParamEyeLOpen ?? 1) + (p.ParamEyeROpen ?? 1)) / 2, 0, 1),
    // Its numbers for the brows are small shifts, the player's go from -1 to 1.
    brow: [p.ParamBrowLY ?? 0, p.ParamBrowRY ?? 0].map((y) => clamp(y * 4, -1, 1)),
    smile: clamp((p.ParamMouthForm ?? 0) * 0.7, 0, 0.45), // more would close the eyes
    // Half a star looks like a grey spot, so it is whole or not there.
    patch: p.ParamEyeStarry > 0.4 ? ["starry_eyes", 1] : ["shy", clamp((p.ParamCheek ?? 0) * 2, 0, 1)],
  };
}

export class Face {
  /** level(): how far the voice that is heard opens the mouth, 0 to 1. */
  constructor(player, level) {
    Object.assign(this, { level, amount: "natural", special: null, fits: [], state: "idle" });
    this.now = { eye: 1, browL: 0, browR: 0, smile: 0, gazeX: 0, gazeY: 0, turn: 0, nod: 0, tilt: 0 };
    this.still = matchMedia("(prefers-reduced-motion: reduce)");
    this.setPlayer(player);
  }

  /** Moves over to another player. A VRM and a PNGTuber have their own. */
  setPlayer(player) {
    this.leave?.();
    this.player = player;
    this.show("calm");
    this.leave = player.use({ order: 5, update: (frame) => this.#update(frame) });
  }

  /** For a newly loaded character. fits: moods that its own expression may stand for. */
  setCharacter(expression, fits) {
    this.special = expression ? specialFace(expression) : null;
    this.fits = fits;
    this.reset(this.state); // a slow character comes in during the call
  }

  /** A call begins, ends, or the preview does. */
  reset(state = "idle") {
    this.state = state;
    this.held = null;
    this.waiting = ""; // the AI's words that haven't been heard yet
    this.sentence = "";
    this.heardPart = 0;
    this.userAt = this.soundAt = this.changedAt = this.movedAt = this.specialAt = -Infinity;
    this.nodAt = 0;
    this.thinkingSince = 0;
    this.show("calm");
    this.player.lookAt(null);
  }

  /** Shows one face until reset. */
  hold(name) {
    this.held = name;
    this.show(name);
    this.#move(FACES[name]?.move);
  }

  // ---- What happens in the call ----

  userSaid() { this.userAt = performance.now(); }

  aiSaid(text) {
    if (performance.now() - Math.max(this.soundAt, this.userAt) > 4000 && !this.waiting) this.sentence = "";
    this.waiting += text;
  }

  /** What was still to be heard won't be. */
  cut() {
    this.waiting = this.sentence = "";
    this.heardPart = 0;
  }

  // ---- What is shown ----

  show(name) {
    this.name = name;
    const face = name === "special" ? this.special : FACES[name];
    const { strength } = AMOUNTS[this.amount] ?? AMOUNTS.natural;
    const { eye = 1, brow = 0, smile = 0, gaze: [gazeX, gazeY] = [0, 0], head: [turn, nod, tilt] = [0, 0, 0] } = face;
    const [browL, browR] = Array.isArray(brow) ? brow : [brow, brow];
    this.target = { eye: eye - 1, browL, browR, smile, gazeX, gazeY, turn, nod, tilt };
    for (const key in this.target) this.target[key] *= strength;
    this.target.eye += 1;
    const vrm = this.player.info?.format === "vrm";
    const [patch, weight] = (vrm ? face.vrm : face.patch) ?? [null, 0];
    if (!this.player.setExpression(patch, weight * strength)) this.player.setExpression(null);
    else if (vrm && patch) this.target.eye = 1; // its own expression narrows the eyes itself
  }

  #move(name) {
    if (!name || this.still.matches) return;
    this.movedAt = performance.now();
    this.player.act(name, AMOUNTS[this.amount]?.strength ?? 1);
  }

  #change(name) {
    const { holdMs, moveMs } = AMOUNTS[this.amount];
    const now = performance.now();
    if (now - this.changedAt < holdMs) return;
    if (this.special && this.fits.includes(name) && now - this.specialAt > SPECIAL_EVERY_MS) name = "special";
    if (name === this.name || (this.name === "special" && this.fits.includes(name) && now - this.specialAt < SPECIAL_MS)) return;
    if (name === "special") this.specialAt = now;
    this.changedAt = now;
    this.show(name);
    if (name === "comfort") this.movedAt = now + CALM_MS; // no bouncing right after that
    if (now - this.movedAt > moveMs) this.#move(FACES[name]?.move);
  }

  #update({ params, dt }) {
    if (this.held === null) {
      if (this.state === "call" && this.amount !== "off") this.#follow(dt);
      else if (this.name !== "calm") this.show("calm");
    }
    const share = 1 - Math.exp(-dt * 9);
    for (const key in this.now) this.now[key] += (this.target[key] - this.now[key]) * share;
    // Multiplied, so that blinks still close the eyes.
    params.eyeLOpen *= this.now.eye;
    params.eyeROpen *= this.now.eye;
    params.browLY = clamp(params.browLY + this.now.browL, -1, 1);
    params.browRY = clamp(params.browRY + this.now.browR, -1, 1);
    params.smile = Math.max(params.smile, this.now.smile);
    params.eyeBallX = clamp(params.eyeBallX + this.now.gazeX, -1, 1);
    params.eyeBallY = clamp(params.eyeBallY + this.now.gazeY, -1, 1);
    params.angleX += this.now.turn;
    params.angleY += this.now.nod;
    params.angleZ += this.now.tilt;
  }

  #follow(dt) {
    const now = performance.now();
    if (this.level() > SOUND) this.soundAt = now;
    if (now - this.soundAt < PAUSE_MS) {
      this.phase = "speaking";
      this.thinkingSince = 0;
      this.player.lookAt(0, 0);
      if (this.level() > SOUND) this.#hear(dt);
      return;
    }
    if (now - this.userAt < USER_PAUSE_MS) {
      if (this.phase !== "listening") this.nodAt = now + this.#nodGap() / 2;
      this.phase = "listening";
      this.thinkingSince = now;
      this.player.lookAt(0, 0);
      this.#change("light");
      if (now > this.nodAt) {
        this.nodAt = now + this.#nodGap();
        if (!this.still.matches) this.player.act("nod", 0.45);
      }
    } else if (this.thinkingSince && now - this.thinkingSince < LONGEST_THOUGHT_MS) {
      if (this.phase !== "thinking") this.changedAt = -Infinity; // short, so it can't wait
      this.phase = "thinking";
      this.player.lookAt(null);
      this.#change("think");
    } else if (now - this.soundAt > AFTER_MS) {
      this.phase = "waiting";
      this.thinkingSince = 0;
      this.player.lookAt(null);
      this.#change("calm");
    }
  }

  #nodGap() {
    const [low, high] = AMOUNTS[this.amount].nodMs;
    return low + Math.random() * (high - low);
  }

  // Moves on in the text about as fast as it is spoken, and only while there is sound.
  #hear(dt) {
    this.heardPart += dt * CHARACTERS_PER_S;
    while (this.heardPart >= 1 && this.waiting) {
      // An English word takes about as long as two Chinese characters.
      const [piece] = this.waiting.match(/^[a-z']+|^[\s\S]/i);
      if (/[。！？!?\n]$/.test(this.sentence)) this.sentence = "";
      this.sentence += piece;
      this.waiting = this.waiting.slice(piece.length);
      this.heardPart -= /^[a-z']+$/i.test(piece) ? 2 : /[\s\p{P}]/u.test(piece) ? 0 : 1;
    }
    if (!this.waiting) this.heardPart = Math.min(this.heardPart, 1);
    if (!this.sentence) return;
    const ended = /[。！？!?\n]$/.test(this.sentence);
    const next = ended ? "" : this.waiting.slice(0, SEEN_AT_ONCE).split(/(?<=[。！？!?\n])/)[0];
    this.#change(moodOf(this.sentence + next));
  }
}
