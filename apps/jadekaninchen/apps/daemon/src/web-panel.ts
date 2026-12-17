import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_WEB_DIST_DIR = path.resolve(__dirname, "../../web/dist");

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

const ASSET_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".css",
  ".map",
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".ico",
  ".woff",
  ".woff2",
  ".json",
]);

const FALLBACK_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Jadekaninchen Control Panel</title>
</head>
<body>
  <main style="max-width:640px;margin:48px auto;padding:0 20px;font-family:system-ui,-apple-system,sans-serif;line-height:1.6">
    <h1>Jadekaninchen Control Panel</h1>
    <p>The web panel has not been built yet (<code>apps/web/dist/index.html</code> was not found).</p>
    <p>Run <code>pnpm run build</code> in <code>apps/jadekaninchen</code> and refresh this page.</p>
  </main>
</body>
</html>`;

export function resolveWebDistDir(override?: string): string {
  const chosen = override?.trim() || process.env.JK_WEB_DIST_DIR?.trim();
  return chosen ? path.resolve(chosen) : DEFAULT_WEB_DIST_DIR;
}

/**
 * Returns the SPA entry HTML (`apps/web/dist/index.html`) or a static fallback notice.
 * S5: NEVER embeds `controlToken` in the HTML body; the frontend reads `?token=...` into
 * `sessionStorage` and strips it from the URL bar, or prompts the user to paste `X-JK-Token`.
 */
export function renderWebPanelHtml(distDir?: string): string {
  const indexPath = path.join(resolveWebDistDir(distDir), "index.html");
  try {
    if (fs.existsSync(indexPath) && fs.statSync(indexPath).isFile()) {
      return fs.readFileSync(indexPath, "utf8");
    }
  } catch {
    // Fall through to static fallback HTML
  }
  return FALLBACK_HTML;
}

function injectRootBase(html: string): string {
  if (/<base\b/i.test(html)) return html;
  return html.replace(/<head([^>]*)>/i, '<head$1>\n  <base href="/" />');
}

function safeResolveStaticPath(
  distDir: string,
  pathname: string,
): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }
  if (decoded.includes("\0") || decoded.includes("\\")) return null;
  const rel = decoded.replace(/^\/+/, "");
  if (!rel) return null;

  const resolvedBase = path.resolve(distDir);
  const resolvedTarget = path.resolve(resolvedBase, rel);
  const relative = path.relative(resolvedBase, resolvedTarget);
  if (
    !relative ||
    relative === "." ||
    relative.startsWith("..") ||
    path.isAbsolute(relative)
  ) {
    return null;
  }
  return resolvedTarget;
}

/**
 * Serves built React SPA static assets from `apps/web/dist` with SPA 404 fallback to `index.html`.
 * Returns `true` if the response was handled.
 */
export function serveWebPanelStatic(
  method: string,
  pathname: string,
  res: http.ServerResponse,
  distDir?: string,
): boolean {
  if (method !== "GET" && method !== "HEAD") return false;
  if (pathname === "/api" || pathname.startsWith("/api/")) return false;

  const resolvedDist = resolveWebDistDir(distDir);

  if (pathname !== "/" && pathname !== "/index.html") {
    const filePath = safeResolveStaticPath(resolvedDist, pathname);
    if (filePath) {
      try {
        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          const ext = path.extname(filePath).toLowerCase();
          const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
          const isHashedAsset = pathname.startsWith("/assets/");
          const content = fs.readFileSync(filePath);
          res.writeHead(200, {
            "content-type": contentType,
            "content-length": String(content.length),
            "x-content-type-options": "nosniff",
            "x-frame-options": "DENY",
            "cache-control": isHashedAsset
              ? "public, max-age=31536000, immutable"
              : "no-cache",
          });
          res.end(method === "HEAD" ? undefined : content);
          return true;
        }
      } catch {
        // Fall through to 404 / SPA fallback check
      }
    }

    // Missing static assets (e.g. /assets/missing.js) must return 404 instead of HTML.
    const ext = path.extname(pathname).toLowerCase();
    if (pathname.startsWith("/assets/") || ASSET_EXTENSIONS.has(ext)) {
      res.writeHead(404, {
        "content-type": "text/plain; charset=utf-8",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
      });
      res.end(method === "HEAD" ? undefined : "Not Found");
      return true;
    }
  }

  // Root `/` or unknown SPA route -> fall back to `index.html`
  const html = injectRootBase(renderWebPanelHtml(resolvedDist));
  const buf = Buffer.from(html, "utf8");
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "content-length": String(buf.length),
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "cache-control": "no-store",
  });
  res.end(method === "HEAD" ? undefined : buf);
  return true;
}
