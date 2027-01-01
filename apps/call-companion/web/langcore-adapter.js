// LivLiv Player 0.7.5 imports LangCore part lists but ignores `angleOpacity`, so parts
// meant for one head angle are all drawn at once and cover the face. This keeps the
// front-view parts only. Written from the packages' data, not from LangCore's code.
const FAINT = 0.05;

function axisOpacity(axis) {
  if (!axis) return 1;
  const { minOpacity: low = 0, maxOpacity: high = 1, fadeInStart, fadeInEnd, fadeOutStart, fadeOutEnd } = axis;
  let share = 1;
  if (fadeInEnd !== undefined) share = Math.min(share, ramp(0, fadeInStart, fadeInEnd));
  if (fadeOutEnd !== undefined) share = Math.min(share, 1 - ramp(0, fadeOutStart, fadeOutEnd));
  return low + (high - low) * share;
}

function ramp(value, start, end) {
  if (end <= start) return value >= end ? 1 : 0;
  return Math.min(1, Math.max(0, (value - start) / (end - start)));
}

export function frontViewRig(rig) {
  const parts = rig.parts.flatMap((part) => {
    // Every `face_*` part but the base is shading for a turned head or a clipped tint.
    if (part.id.startsWith("face_") && part.id !== "face_base") return [];
    const opacity = (part.opacity ?? 1) * axisOpacity(part.angleOpacity?.x) * axisOpacity(part.angleOpacity?.y);
    if (opacity < FAINT) return [];
    const { angleOpacity, ...rest } = part;
    return [{ ...rest, opacity }];
  });
  return { ...rig, parts };
}

async function get(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${response.status} ${url}`);
  return response;
}

// Parts drawn larger than their box are taken for full-canvas art by the importer (a face
// as tall as the body), and they overrun its pixel limit. Bring each to its box's size.
async function fitToBounds(blob, { w, h }) {
  const width = Math.max(1, Math.round(w));
  const height = Math.max(1, Math.round(h));
  const source = await createImageBitmap(blob);
  if (source.width === width && source.height === height) return blob;
  const sized = await createImageBitmap(source, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" });
  const canvas = new OffscreenCanvas(width, height);
  canvas.getContext("2d").drawImage(sized, 0, 0);
  source.close();
  sized.close();
  return canvas.convertToBlob({ type: "image/png" });
}

/** Files for `loadAny()`: the front-view part list and its images, one per part. */
export async function langcoreFiles(rigUrl) {
  const rig = frontViewRig(await (await get(rigUrl)).json());
  const files = new Map();
  await Promise.all(
    rig.parts.map(async (part) => {
      const blob = await (await get(new URL(part.src, rigUrl))).blob();
      part.src = `parts/${part.id}.png`;
      files.set(part.src, await fitToBounds(blob, part.bounds));
    }),
  );
  files.set("rig.json", new Blob([JSON.stringify(rig)], { type: "application/json" }));
  return { files, partCount: rig.parts.length };
}
