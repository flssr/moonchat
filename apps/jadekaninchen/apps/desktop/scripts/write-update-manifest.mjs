import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP_DIR = path.resolve(__dirname, "..");
const WORKSPACE_ROOT = path.resolve(DESKTOP_DIR, "../..");
const DEFAULT_RELEASE_DIR = path.join(WORKSPACE_ROOT, "release");
const DEFAULT_ASSET_NAME = "Jadekaninchen-win.zip";
const DEFAULT_RELEASE_TAG = "jadekaninchen-latest";
const DEFAULT_REPO = "flssr/moonchat";

/**
 * Generates `<zip>.sha256` and `latest.json` matching `shell/updater.rs`'s
 * semver-only `UpdateFeedManifest` contract (`version`, `sha256`, `size`, `url`).
 */
export function writeUpdateManifest({
  releaseDir = DEFAULT_RELEASE_DIR,
  assetName = DEFAULT_ASSET_NAME,
  releaseTag = DEFAULT_RELEASE_TAG,
  repo = DEFAULT_REPO,
  version,
} = {}) {
  const zipPath = path.join(releaseDir, assetName);
  if (!fs.existsSync(zipPath)) {
    throw new Error(`Release zip missing: ${zipPath}`);
  }
  const bytes = fs.readFileSync(zipPath);
  if (bytes.length === 0) {
    throw new Error(`Release zip is empty: ${zipPath}`);
  }

  const pkg = JSON.parse(
    fs.readFileSync(path.join(WORKSPACE_ROOT, "package.json"), "utf8"),
  );
  const resolvedVersion = (version ?? pkg.version ?? "").trim();
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(resolvedVersion)) {
    throw new Error(`Invalid release semver version: "${resolvedVersion}"`);
  }

  const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
  const url = `https://github.com/${repo}/releases/download/${releaseTag}/${assetName}`;
  const manifest = {
    version: resolvedVersion,
    sha256,
    size: bytes.length,
    url,
  };

  const manifestPath = path.join(releaseDir, "latest.json");
  const shaPath = path.join(releaseDir, `${assetName}.sha256`);
  fs.writeFileSync(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  fs.writeFileSync(shaPath, `${sha256}  ${assetName}\n`, "utf8");
  return { manifest, manifestPath, shaPath };
}

function getArgValue(args, flag) {
  const idx = args.indexOf(flag);
  if (idx === -1 || idx + 1 >= args.length) return undefined;
  return args[idx + 1];
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const args = process.argv.slice(2);
  const { manifest, manifestPath, shaPath } = writeUpdateManifest({
    releaseDir: getArgValue(args, "--release-dir"),
    assetName: getArgValue(args, "--asset"),
    releaseTag: getArgValue(args, "--tag"),
    repo: getArgValue(args, "--repo"),
    version: getArgValue(args, "--version"),
  });
  console.log(`[manifest] Wrote ${manifestPath} and ${shaPath}`);
  console.log(JSON.stringify(manifest, null, 2));
}
