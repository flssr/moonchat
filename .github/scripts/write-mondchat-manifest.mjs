import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_REPO = "flssr/moonchat";

/**
 * Computes a deterministic monotonic build number from major.minor.patch so legacy
 * Flutter clients (which only compare integer `build`) always upgrade seamlessly
 * across workflows regardless of per-workflow GITHUB_RUN_NUMBER resets.
 */
export function computeStableBuildNumber(version) {
  const match = String(version ?? "")
    .trim()
    .match(/^(\d+)\.(\d+)\.(\d+)/);
  if (!match) {
    throw new Error(`Invalid semver version: "${version}"`);
  }
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  const patch = Number.parseInt(match[3], 10);
  if (minor >= 1000 || patch >= 1000) {
    throw new Error(
      `Version minor/patch must be < 1000 for monotonic build encoding: "${version}"`,
    );
  }
  return major * 1_000_000 + minor * 1_000 + patch;
}

export function writeMondchatManifest({
  releaseDir,
  assetName,
  installerName,
  releaseTag,
  repo = DEFAULT_REPO,
  channel = "stable",
  version,
  build,
  publishedAt,
}) {
  if (!releaseDir || !assetName || !releaseTag) {
    throw new Error("releaseDir, assetName, and releaseTag are required");
  }
  const resolvedVersion = String(version ?? "").trim();
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(resolvedVersion)) {
    throw new Error(`Invalid release semver version: "${resolvedVersion}"`);
  }

  const zipPath = path.join(releaseDir, assetName);
  if (!fs.existsSync(zipPath)) {
    throw new Error(`Release zip missing: ${zipPath}`);
  }
  const zipBytes = fs.readFileSync(zipPath);
  if (zipBytes.length === 0) {
    throw new Error(`Release zip is empty: ${zipPath}`);
  }

  const resolvedBuild =
    build !== undefined && build !== null && String(build).trim() !== ""
      ? Number.parseInt(String(build), 10)
      : computeStableBuildNumber(resolvedVersion);
  if (!Number.isInteger(resolvedBuild) || resolvedBuild <= 0) {
    throw new Error(`Invalid positive integer build number: "${build}"`);
  }

  const sha256 = crypto.createHash("sha256").update(zipBytes).digest("hex");
  const baseDownloadUrl = `https://github.com/${repo}/releases/download/${releaseTag}`;
  const manifest = {
    schemaVersion: 1,
    product: "mondchat",
    channel,
    version: resolvedVersion,
    build: resolvedBuild,
    publishedAt: publishedAt ?? new Date().toISOString(),
    sha256,
    size: zipBytes.length,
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
    writeMondchatManifest({
      releaseDir: getArgValue(args, "--release-dir"),
      assetName: getArgValue(args, "--asset"),
      installerName: getArgValue(args, "--installer"),
      releaseTag: getArgValue(args, "--tag"),
      repo: getArgValue(args, "--repo"),
      channel: getArgValue(args, "--channel"),
      version: getArgValue(args, "--version"),
      build: getArgValue(args, "--build"),
      publishedAt: getArgValue(args, "--published-at"),
    });
  console.log(
    `[manifest] Wrote ${manifestPath}, ${shaPath}${installerShaPath ? `, ${installerShaPath}` : ""}`,
  );
  console.log(JSON.stringify(manifest, null, 2));
}
