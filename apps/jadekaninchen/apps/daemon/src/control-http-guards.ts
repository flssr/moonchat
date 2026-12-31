import { timingSafeEqual } from "node:crypto";

export const ALLOWED_LOOPBACK_HOSTS = new Set([
  "127.0.0.1",
  "localhost",
  "::1",
  "[::1]",
]);

export const STATE_CHANGING_METHODS = new Set([
  "POST",
  "PUT",
  "DELETE",
  "PATCH",
]);

export function parseHostHeaderHostname(
  hostHeader: string | undefined,
): string | null {
  if (!hostHeader || !hostHeader.trim()) return null;
  try {
    const parsed = new URL(`http://${hostHeader.trim()}`);
    return parsed.hostname.toLowerCase();
  } catch {
    return null;
  }
}

export function isAllowedLoopbackOrigin(
  originOrReferer: string,
  expectedPort: number,
): boolean {
  try {
    const u = new URL(originOrReferer);
    if (u.protocol !== "http:" && u.protocol !== "https:") return false;
    if (!ALLOWED_LOOPBACK_HOSTS.has(u.hostname.toLowerCase())) return false;
    const port = u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80;
    return port === expectedPort;
  } catch {
    return false;
  }
}

export function safeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}
