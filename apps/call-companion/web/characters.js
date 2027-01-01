// The characters to call, and who made them. They are not part of this repository: fetch.ps1 gets
// them. The wording follows the LICENSE.md in each character's folder.
const PIXIV = "https://www.pixiv.net/artworks/148186519";
const US = "https://github.com/Sonata1015/aigirls-live2d-usmodels";
const CN = "https://github.com/Sonata1015/aigirls-live2d-cnmodels";

// y: a little lower in the call than the others, so that the tip of the tail doesn't show in a corner.
// fits: the moods (see expressions.js) that the character's own expression may stand for now and then.
export const CHARACTERS = {
  claude: { name: "Claude 娘", fits: ["light"], source: US, page: ["《AI 娘化》p2", PIXIV] },
  astra: { name: "GPT 娘", fits: ["calm", "think"], source: US, page: ["《AI 娘化》p3", PIXIV] },
  gemini: { name: "Gemini 娘", fits: ["excited", "happy"], source: US, page: ["《AI 娘化》p4", PIXIV] },
  grok: { name: "Grok 娘", fits: ["proud", "happy"], source: US, page: ["《AI 娘化》p7", PIXIV] },
  deepseek: { name: "DeepSeek 娘", fits: ["happy", "proud"], source: CN, page: ["《AI 娘化》p0", PIXIV], shareAlike: true, y: -0.54 },
  glm: { name: "GLM 娘", fits: ["calm"], source: CN, page: ["《AI 娘化》p6", PIXIV] },
  kimi: { name: "Kimi 娘", fits: ["think", "surprised"], source: CN, page: ["《AI 娘化》p5", PIXIV] },
  minimax: { name: "MiniMax 娘", fits: ["happy", "excited"], source: CN, page: ["《AI 娘化》p15", PIXIV] },
  qwen: { name: "Qwen 娘", fits: ["light", "calm"], source: CN, page: ["千问三视图说明", "https://www.bilibili.com/opus/1238267551429951496"] },
};

const ZIP = ["ZipZipPipe", "https://space.bilibili.com/4168597"];
const MAKER = ["@Sonata1015", "https://github.com/Sonata1015"];
const LICENSE = ["CC BY-NC-SA 4.0", "https://creativecommons.org/licenses/by-nc-sa/4.0/"];

// Texts and [text, address] links. The window opens these addresses in the user's own browser.
function paragraph(...parts) {
  const p = document.createElement("p");
  p.append(...parts.map((part) => (typeof part === "string" ? part : Object.assign(document.createElement("a"), { textContent: part[0], href: part[1], target: "_blank" }))));
  return p;
}

/** The credits of all characters. */
export function credits() {
  const list = [
    paragraph("非官方同人作品，限非商业用途。产品和商标属于各自权利人。"),
    paragraph("本程序的改动：加载时只用正面图层，并把图片缩到各自的框内；头像是角色包里自带的，呼叫界面的背景由它模糊而成。"),
  ];
  list.push(paragraph("导入的 3D 角色用 ", ["three.js", "https://github.com/mrdoob/three.js"], " 和 ", ["three-vrm", "https://github.com/pixiv/three-vrm"], " 绘制（MIT 许可）。导入的角色由你自己提供，权利属于各自的作者。"));
  for (const { name, source, page, shareAlike } of Object.values(CHARACTERS)) {
    const title = Object.assign(document.createElement("h3"), { textContent: name });
    list.push(title);
    if (shareAlike) {
      list.push(paragraph("原角色「溟月」设计：", ["上善无形", "https://space.bilibili.com/4456176"], "。女仆造型：", ZIP, "（", page, "）。模型制作：", MAKER, "。"));
      list.push(paragraph("角色美术及其改编按 ", LICENSE, " 分享：保留署名、来源、许可链接和改动说明，仅限非商业用途，改编后以相同方式共享。"));
    } else list.push(paragraph("人设原案：", ZIP, "（", page, "）。模型制作：", MAKER, "。限个人、非商业用途。"));
    list.push(paragraph("来源：", [source.replace("https://github.com/", ""), source]));
  }
  return list;
}
