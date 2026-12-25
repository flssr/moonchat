import type http from "node:http";
import type { CompanionService } from "@jadekaninchen/companion";
import type { ConfigStore } from "@jadekaninchen/core";

const MAX_COVER_BYTES = 8 * 1024 * 1024;
const MAX_COVER_JSON_BYTES = 12 * 1024 * 1024;
// Flat pattern avoids V8 regexp stack overflow on multi-megabyte base64 strings; length % 4 enforces padding.
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/;

export interface CoverRouteDeps {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  method: string;
  pathname: string;
  store: ConfigStore;
  companion: CompanionService;
  readJsonBody: (
    req: http.IncomingMessage,
    maxBytes?: number,
  ) => Promise<Record<string, unknown>>;
  json: (status: number, data: unknown) => void;
}

/**
 * Handles `/api/personas/samples`, GET `/api/accounts/:id/personas`,
 * and GET/PUT/DELETE `/api/accounts/:id/personas/:personaId/cover`.
 * Returns true if the request matched and was handled.
 */
export async function handlePersonaCoverRoute(
  deps: CoverRouteDeps,
): Promise<boolean> {
  if (deps.method === "GET" && deps.pathname === "/api/personas/samples") {
    deps.json(200, { samples: deps.companion.persona.listSamplePersonas() });
    return true;
  }

  const listMatch = deps.pathname.match(/^\/api\/accounts\/([^/]+)\/personas$/);
  if (listMatch && deps.method === "GET") {
    const id = decodeURIComponent(listMatch[1]);
    const acc = deps.store.getAccount(id);
    if (!acc) {
      deps.json(404, { error: "Account not found" });
      return true;
    }
    deps.companion.persona.ensurePresetPersonas(id);
    deps.json(200, {
      current: acc.persona || "default",
      personas: deps.companion.persona.listPersonas(id),
    });
    return true;
  }

  const match = deps.pathname.match(
    /^\/api\/accounts\/([^/]+)\/personas\/([^/]+)\/cover$/,
  );
  if (!match) return false;
  const accountId = decodeURIComponent(match[1]);
  const personaId = decodeURIComponent(match[2]);
  if (!deps.store.getAccount(accountId)) {
    deps.json(404, { error: "Account not found" });
    return true;
  }

  if (deps.method === "GET") {
    const cover = deps.companion.persona.getPersonaCover(accountId, personaId);
    if (!cover) {
      deps.res.writeHead(404, { "Content-Type": "application/json" });
      deps.res.end(JSON.stringify({ error: "Cover not found" }));
      return true;
    }
    deps.res.writeHead(200, {
      "Content-Type": cover.mime,
      "Content-Length": String(cover.bytes.length),
      ETag: `"${cover.rev}"`,
      "Cache-Control": "no-store",
      "x-content-type-options": "nosniff",
    });
    deps.res.end(cover.bytes);
    return true;
  }

  if (deps.method === "PUT") {
    let body: Record<string, unknown>;
    try {
      body = await deps.readJsonBody(deps.req, MAX_COVER_JSON_BYTES);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      deps.json(msg.startsWith("Request body exceeds ") ? 413 : 400, {
        error: msg,
      });
      return true;
    }
    const rawBase64 =
      typeof body.dataBase64 === "string" ? body.dataBase64 : "";
    const compactBase64 = rawBase64.replace(/\s+/g, "");
    if (
      !compactBase64 ||
      compactBase64.length % 4 !== 0 ||
      !BASE64_PATTERN.test(compactBase64)
    ) {
      deps.json(400, { error: "Cover image data must be valid base64" });
      return true;
    }
    const bytes = Buffer.from(compactBase64, "base64");
    if (bytes.length > MAX_COVER_BYTES) {
      deps.json(413, { error: "Persona cover image exceeds 8 MB limit" });
      return true;
    }
    const ext = body.ext === undefined ? "png" : String(body.ext);
    const coverRev = deps.companion.persona.savePersonaCover(
      accountId,
      personaId,
      bytes,
      ext,
    );
    deps.json(200, {
      ok: true,
      coverRev,
      personas: deps.companion.persona.listPersonas(accountId),
    });
    return true;
  }

  if (deps.method === "DELETE") {
    const deleted = deps.companion.persona.deletePersonaCover(
      accountId,
      personaId,
    );
    deps.json(deleted ? 200 : 404, {
      ok: deleted,
      personas: deps.companion.persona.listPersonas(accountId),
    });
    return true;
  }

  return false;
}
