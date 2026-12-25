import type http from "node:http";
import type { CompanionService } from "@jadekaninchen/companion";
import type { ConfigStore } from "@jadekaninchen/core";

const MAX_COVER_JSON_BYTES = 12 * 1024 * 1024;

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
    deps.companion.persona.ensurePresetPersonas(id);
    deps.json(200, {
      current: acc?.persona || "default",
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
    });
    deps.res.end(cover.bytes);
    return true;
  }

  if (deps.method === "PUT") {
    const body = await deps.readJsonBody(deps.req, MAX_COVER_JSON_BYTES);
    const dataBase64 = String(body.dataBase64 ?? "");
    const ext = String(body.ext ?? "png");
    if (!dataBase64.trim()) {
      throw new Error("Cover image data cannot be empty");
    }
    const bytes = Buffer.from(dataBase64, "base64");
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
