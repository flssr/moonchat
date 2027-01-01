// Characters the user brings along: reads their files, tells what they can do, and draws their portraits. The files come
// from anyone. They are read as data, and every name in them is shown as text.
import { importModel } from "@livliv-dev/player/import";
import { langcoreFiles } from "langcore-adapter";

const FOLDER = "https://imported.example";
const PICTURE = /\.(png|jpe?g|webp)$/i;
const MOST_PARTS = 512; // as in the player
const MOST_SIDE = 8192;

export const portraitOf = (id, soft = "") => `${FOLDER}/${id}/portrait${soft}.webp`;
const address = (id, file) => `${FOLDER}/${id}/files/${file.split("/").map(encodeURIComponent).join("/")}`;

async function read(id, file) {
  const response = await fetch(address(id, file));
  if (!response.ok) throw new Error(`没能打开 ${file}`);
  return response.blob();
}

/** "vrm", "png" (a picture for the open mouth and one for the closed) or "layered" */
export function kindOf(files) {
  if (files.length === 1 && /\.vrm$/i.test(files[0])) return "vrm";
  const text = files.some((f) => !PICTURE.test(f) && !/\.txt$/i.test(f));
  const pictures = files.filter((f) => PICTURE.test(f));
  return !text && pictures.length >= 1 && pictures.length <= 4 ? "png" : "layered";
}

/** Which picture is which, by their names. Without a hint the first is the closed mouth. */
export function pngRoles(files, swapped = false) {
  const pictures = files.filter((f) => PICTURE.test(f));
  if (pictures.length < 2) throw new Error("需要两张图片：一张闭嘴，一张张嘴。请一起选中。");
  const base = (f) => f.split("/").pop().replace(/\.[^.]*$/, "");
  const blinks = (f) => /blink|eyes?[-_ ]?closed|眨|闭眼/i.test(base(f));
  const opens = (f) => /open|talk|张嘴|张口|开口|开嘴|说话/i.test(base(f).replace(/eyes?[-_ ]?open|睁眼/gi, ""));
  const awake = pictures.filter((f) => !blinks(f));
  if (awake.length < 2) throw new Error("分不清哪张是闭嘴、哪张是张嘴。可以把文件命名为 closed 和 open。");
  let open = awake.find(opens) ?? awake[1];
  let closed = awake.find((f) => f !== open);
  if (swapped) [open, closed] = [closed, open];
  const roles = { closed, open };
  const asleep = pictures.filter(blinks);
  const both = asleep.find(opens);
  const blink = asleep.find((f) => f !== both);
  if (blink) roles.blink = blink;
  if (both) roles["blink-open"] = both;
  return roles;
}

// A LangCore pack, whose parts for a turned head only our adapter leaves out.
async function langcoreList(id, files) {
  const list = files.find((f) => /(^|\/)rig\.json$/i.test(f));
  if (!list) return null;
  let rig;
  try { rig = JSON.parse(await (await read(id, list)).text()); } catch { return null; }
  if (!Array.isArray(rig?.parts) || !rig.parts.some((p) => p?.angleOpacity)) return null;
  const fine = rig.parts.length <= MOST_PARTS && rig.parts.every((p) => typeof p?.id === "string" && typeof p.src === "string" && !/^[a-z]+:|^\/|\\|(^|\/)\.\.(\/|$)/i.test(p.src) && p.bounds?.w > 0 && p.bounds.w <= MOST_SIDE && p.bounds?.h > 0 && p.bounds.h <= MOST_SIDE);
  if (!fine) throw new Error("角色包的部件清单有问题，或者部件太大、太多。");
  return list;
}

/** The character's own expression in a LangCore pack, for Face.setCharacter. Only numbers are taken from it. */
async function ownExpression(id, files) {
  const file = files.find((f) => /(^|\/)pack\.json$/i.test(f));
  if (!file) return undefined;
  try {
    const found = JSON.parse(await (await read(id, file)).text()).expressions.find((e) => e.id !== "listen" && e.params);
    const params = Object.fromEntries(Object.entries(found.params).filter(([, v]) => Number.isFinite(v)));
    return { nameZh: String(found.nameZh ?? "专属").slice(0, 12), params };
  } catch {
    return undefined;
  }
}

// The importer hides the iris behind the starry eyes, which leaves white eyes where the stars are only a glint.
/** An imported model's files, with both drawn. Nothing is written back. */
export async function withStarryIris({ files }) {
  const model = JSON.parse(await files.get("model.json").text());
  for (const { role, hide } of model.rig?.layers ?? model.layers) if (/^(iris|shine)_/.test(role)) delete hide?.starry_eyes;
  return new Map(files).set("model.json", new Blob([JSON.stringify(model)], { type: "application/json" }));
}

/** Loads one into the player for its kind. Resolves to { info, expression }. */
export async function loadOwn({ id, kind, files, swapped }, player) {
  if (kind === "png") {
    const roles = Object.entries(pngRoles(files, swapped));
    const pictures = await Promise.all(roles.map(async ([role, file]) => [role + file.match(/\.[^.]*$/)[0], await read(id, file)]));
    return { info: await player.load(new Map(pictures)) };
  }
  if (kind === "vrm") {
    const info = await player.load(new Map([["character.vrm", await read(id, files.find((f) => /\.vrm$/i.test(f)))]]));
    // An expression with an open mouth and the visemes add up to a torn face, and some stop the visemes altogether. This
    // way the visemes get weaker with the expression, and the mouth goes on talking.
    const { presetExpressionMap = {} } = player.body.vrm.expressionManager ?? {};
    for (const name of ["happy", "angry", "sad", "relaxed", "surprised"]) if (presetExpressionMap[name]) presetExpressionMap[name].overrideMouth = "blend";
    return { info };
  }
  const langcore = await langcoreList(id, files);
  const source = langcore
    ? (await langcoreFiles(address(id, langcore))).files
    : files.length === 1
      ? new File([await read(id, files[0])], files[0])
      : new Map(await Promise.all(files.map(async (f) => [f, await read(id, f)])));
  const imported = await importModel(source);
  return { info: await player.load(imported.format === "livliv" ? imported.files : await withStarryIris(imported)), expression: langcore ? await ownExpression(id, files) : undefined };
}

const REASONS = {
  "too-large": "太大了，超过了播放器的上限",
  "not-a-model": "不是能识别的角色文件",
  "missing-file": "缺少需要的文件",
  "missing-feature": "用了这里不支持的功能",
  invalid: "文件有问题",
  "no-webgl": "这台电脑的浏览器组件不能画 3D",
  "context-lost": "显卡中断了绘制，请重试",
};

/** Why one couldn't be loaded, for the user. */
export function reasonOf(error) {
  const text = String(error?.message ?? error);
  const packed = text.match(/compressed with (\w+)/)?.[1];
  if (packed) return `这个 VRM 用 ${packed} 压缩过，这里读不了。请在导出软件里关掉压缩，再导出一次。`;
  if (/glTF without VRM data/.test(text)) return "这是普通 glTF，不是 VRM。请用 VRM 导出功能重新导出。";
  if (/lacks humanoid bones/.test(text)) return `这个 VRM 缺少必需的人形骨骼：${text.match(/\(([^)]*)\)/)?.[1] ?? ""}。请在导出软件里指定骨骼后重新导出。`;
  const why = REASONS[error?.code];
  return why ? `${why}。（${text.replace(/^LivLiv[^:]*: /, "").slice(0, 200)}）` : text.slice(0, 300);
}

// ---- What it can do ----

const SIZE = [800, 640];

async function pixels(player, pose, dt = 0) {
  player.renderPose(pose, dt, SIZE);
  return pixelsNow(player);
}

async function pixelsNow(player) {
  const canvas = new OffscreenCanvas(...SIZE);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(player.canvas, 0, 0);
  return context.getImageData(0, 0, ...SIZE).data;
}

function difference(a, b) {
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) + Math.abs(a[i + 3] - b[i + 3]) > 24) changed++;
  return changed;
}

/** Tries it out on its canvas, unseen: { mouth, blink, expressions: [names], hair }. The player is paused afterwards. */
export async function inspect(player, info) {
  player.pause();
  const pose = structuredClone(player.getPose());
  for (const key in pose.params) pose.params[key] = 0;
  Object.assign(pose.params, { eyeLOpen: 1, eyeROpen: 1 });
  pose.expr = {};
  const posed = (params) => ({ ...pose, params: { ...pose.params, ...params } });
  const rest = await pixels(player, pose);
  const mouth = difference(rest, await pixels(player, posed({ mouthOpen: 1 }))) > 20;
  const blink = difference(rest, await pixels(player, posed({ eyeLOpen: 0, eyeROpen: 0 }))) > 20;
  // The head jumps to the side and stays there. What still moves after that swings.
  const turned = posed({ angleX: 25, angleZ: 15 });
  let hair = false;
  if (info.format !== "png") {
    await pixels(player, pose, 0.05);
    let last = null;
    for (let i = 0; i < 8; i++) {
      const next = await pixels(player, turned, 0.05);
      if (last && i > 1 && difference(last, next) > 20) hair = true;
      last = next;
    }
  }
  return { mouth, blink, expressions: info.expressions.filter((e) => e.id !== "smile").map((e) => e.label || e.id), hair };
}

/** zoom and y that show it from the head to the chest, like the built-in characters. */
export function framing(player, kind) {
  if (kind === "png") return { zoom: 1, y: 0 };
  player.pause();
  const { view, canvas } = player;
  const [width, height] = [canvas.clientWidth, canvas.clientHeight];
  const at = (zoom, y) => {
    Object.assign(view, { zoom, y });
    player.resize();
    const head = player.getAnchor("head");
    return head && { y: head.y, size: (head.scale * width) / height };
  };
  const first = at(1, 0);
  if (!first?.size) return { zoom: 1, y: 0 };
  const zoom = Math.min(12, Math.max(0.3, 0.2 / first.size));
  const low = at(zoom, 0);
  const high = at(zoom, 0.1);
  const y = low.y === high.y ? 0 : Math.min(10, Math.max(-10, (0.1 * (low.y - 0.36)) / (low.y - high.y)));
  Object.assign(view, { zoom, y });
  return { zoom, y };
}

const base64 = async (canvas) => {
  const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: "image/webp", quality: 0.86 })).arrayBuffer());
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
};

/** Its head as { portrait, soft }, base64 WebP pictures like the ones of the built-in characters. */
export async function portrait(player, kind) {
  player.pause();
  const pose = structuredClone(player.getPose());
  Object.assign(pose.params, { angleX: 0, angleY: 0, angleZ: 0, eyeBallX: 0, eyeBallY: 0, eyeLOpen: 1, eyeROpen: 1, mouthOpen: 0 });
  const side = 1200;
  player.renderPose(pose, 0, [side, side]);
  const head = player.getAnchor("head");
  // A PNG's head is only guessed at, so more of the picture is shown.
  const size = Math.min(side, Math.max(200, head ? head.scale * side * { png: 3.6, vrm: 3, layered: 2.2 }[kind] : side));
  const x = (head?.x ?? 0.5) * side - size / 2;
  const y = (head?.y ?? 0.4) * side - size / 2;
  const draw = (to) => {
    const canvas = new OffscreenCanvas(to, to);
    const context = canvas.getContext("2d");
    context.fillStyle = "#efe2d6";
    context.fillRect(0, 0, to, to);
    context.imageSmoothingQuality = "high";
    context.drawImage(player.canvas, x, y, size, size, 0, 0, to, to);
    return base64(canvas);
  };
  return { portrait: await draw(480), soft: await draw(24) };
}

const USE = { everyone: "所有人都可以使用", licensed: "只有得到作者许可的人可以使用", author: "只有作者本人可以使用" };
const COMMERCIAL = { allow: "可以商用", corporation: "可以商用（包括公司）", "personal profit": "个人可以商用", "personal non-profit": "仅限个人非商业用途", disallow: "不可商用" };

/** The terms in a VRM, as lines of text. */
export function terms(meta) {
  if (!meta) return ["文件里没有写作者和许可，请自己确认可以使用。"];
  const may = (value, what) => (value === null || value === undefined ? null : `${value ? "允许" : "不允许"}${what}`);
  return [
    `作者：${meta.author?.name ?? "没有写"}`,
    `使用：${USE[meta.use] ?? "没有写"}；${COMMERCIAL[meta.commercial] ?? "没有写能否商用"}`,
    [may(meta.redistribution, "再分发"), meta.modification && (/^prohibited$/i.test(meta.modification) ? "不允许修改" : "允许修改"), may(meta.violence, "暴力表现"), may(meta.sexual, "性表现")].filter(Boolean).join("；"),
    meta.license ? `许可：${[meta.license.id, meta.license.url].filter(Boolean).join(" ")}` : "许可：没有写",
  ].filter(Boolean).map((line) => line.slice(0, 300));
}
