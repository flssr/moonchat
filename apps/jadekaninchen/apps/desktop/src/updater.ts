export const DEFAULT_UPDATE_FEED_URL =
  "https://github.com/flssr/moonchat/releases/download/jadekaninchen-latest/latest.json";

export interface UpdateFeedManifest {
  version?: string;
  build?: number;
  url?: string;
  sha256?: string;
  size?: number;
  releaseNotes?: string;
}

export type UpdateCheckResult =
  | {
      status: "up-to-date";
      currentVersion: string;
      latestVersion: string;
      checkedAt: string;
    }
  | {
      status: "available";
      currentVersion: string;
      latestVersion: string;
      downloadUrl: string;
      releaseNotes?: string;
      checkedAt: string;
    }
  | {
      status: "error";
      currentVersion: string;
      message: string;
      checkedAt: string;
    };

function parseVersionParts(version: string): [number, number, number] {
  const cleaned = version.trim().replace(/^v/i, "").split(/[-+]/)[0] ?? "";
  const parts = cleaned.split(".").map((n) => Number.parseInt(n, 10));
  return [
    Number.isFinite(parts[0]) ? parts[0] : 0,
    Number.isFinite(parts[1]) ? parts[1] : 0,
    Number.isFinite(parts[2]) ? parts[2] : 0,
  ];
}

export function compareSemver(a: string, b: string): number {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

export async function checkForUpdates(options: {
  currentVersion: string;
  currentBuild?: number;
  feedUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<UpdateCheckResult> {
  const checkedAt = new Date().toISOString();
  const currentVersion = options.currentVersion.trim() || "0.0.0";
  const feedUrl = (
    options.feedUrl?.trim() ||
    process.env.JK_UPDATE_FEED_URL?.trim() ||
    DEFAULT_UPDATE_FEED_URL
  ).trim();
  const fetchImpl = options.fetchImpl ?? fetch;

  try {
    const sep = feedUrl.includes("?") ? "&" : "?";
    const res = await fetchImpl(`${feedUrl}${sep}t=${Date.now()}`, {
      method: "GET",
      redirect: "follow",
      signal: AbortSignal.timeout(10_000),
      headers: {
        accept: "application/json",
        "user-agent": `Jadekaninchen/${currentVersion}`,
      },
    });
    if (!res.ok) {
      return {
        status: "error",
        currentVersion,
        message: `HTTP ${res.status}`,
        checkedAt,
      };
    }
    const manifest = (await res.json()) as UpdateFeedManifest;
    const latestVersion =
      typeof manifest.version === "string" ? manifest.version.trim() : "";
    if (!latestVersion) {
      return {
        status: "error",
        currentVersion,
        message: "Update manifest is missing the version field",
        checkedAt,
      };
    }

    const cmp = compareSemver(latestVersion, currentVersion);
    const hasNewerBuild =
      cmp === 0 &&
      typeof manifest.build === "number" &&
      typeof options.currentBuild === "number" &&
      manifest.build > options.currentBuild;

    if (cmp > 0 || hasNewerBuild) {
      const downloadUrl =
        typeof manifest.url === "string" && manifest.url.startsWith("https://")
          ? manifest.url
          : "https://github.com/flssr/moonchat/releases";
      return {
        status: "available",
        currentVersion,
        latestVersion,
        downloadUrl,
        releaseNotes:
          typeof manifest.releaseNotes === "string"
            ? manifest.releaseNotes
            : undefined,
        checkedAt,
      };
    }

    return {
      status: "up-to-date",
      currentVersion,
      latestVersion,
      checkedAt,
    };
  } catch (err) {
    return {
      status: "error",
      currentVersion,
      message: err instanceof Error ? err.message : String(err),
      checkedAt,
    };
  }
}
