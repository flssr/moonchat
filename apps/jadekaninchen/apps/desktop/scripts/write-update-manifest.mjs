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
 * Generates `<zip>.sha256` (plus optional `<installer>.sha256`) and `latest.json`
 * matching `shell/updater.rs`'s semver-only contract (`version`, `sha256`, `size`, `url`).
 */
export function writeUpdateManifest({
  releaseDir = DEFAULT_RELEASE_DIR,
  assetName = DEFAULT_ASSET_NAME,
  installerName,
  releaseTag = DEFAULT_RELEASE_TAG,
  repo = DEFAULT_REPO,
  channel = "stable",
  version,
  publishedAt,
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
  const baseDownloadUrl = `https://github.com/${repo}/releases/download/${releaseTag}`;
  const manifest = {
    schemaVersion: 1,
    product: "jadekaninchen",
    channel,
    version: resolvedVersion,
    publishedAt: publishedAt ?? new Date().toISOString(),
    sha256,
    size: bytes.length,
    url: `${baseDownloadUrl}/${assetName}`,
    releaseNotesUrl: `https://github.com/${repo}/releases/tag/${releaseTag}`,
  };

  let installerShaPath = null;
  if (installerName) {
    const installerPath = path.join(releaseDir, installerName);
    if (!fs.existsSync(installerPath)) {
      throw new Error(`Release installer missing: ${installerPath}`);
    }
    const installerBytes = fs.readFileSync(installerPath);
    if (installerBytes.length === 0) {
      throw new Error(`Release installer is empty: ${installerPath}`);
    }
    const installerSha256 = crypto
      .createHash("sha256")
      .update(installerBytes)
      .digest("hex");
    manifest.installerUrl = `${baseDownloadUrl}/${installerName}`;
    manifest.installerSha256 = installerSha256;
    manifest.installerSize = installerBytes.length;
    installerShaPath = path.join(releaseDir, `${installerName}.sha256`);
    fs.writeFileSync(
      installerShaPath,
      `${installerSha256}  ${installerName}\n`,
      "utf8",
    );
  }

  const manifestPath = path.join(releaseDir, "latest.json");
  const shaPath = path.join(releaseDir, `${assetName}.sha256`);
  fs.writeFileSync(
    manifestPath,
    `${JSON.stringify(manifest, null, 2)}\n`,
    "utf8",
  );
  fs.writeFileSync(shaPath, `${sha256}  ${assetName}\n`, "utf8");
  return { manifest, manifestPath, shaPath, installerShaPath };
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
  const { manifest, manifestPath, shaPath, installerShaPath } =
    writeUpdateManifest({
      releaseDir: getArgValue(args, "--release-dir"),
      assetName: getArgValue(args, "--asset"),
      installerName: getArgValue(args, "--installer"),
      releaseTag: getArgValue(args, "--tag"),
      repo: getArgValue(args, "--repo"),
      channel: getArgValue(args, "--channel"),
      version: getArgValue(args, "--version"),
      publishedAt: getArgValue(args, "--published-at"),
    });
  console.log(
    `[manifest] Wrote ${manifestPath}, ${shaPath}${installerShaPath ? `, ${installerShaPath}` : ""}`,
  );
  console.log(JSON.stringify(manifest, null, 2));
}
