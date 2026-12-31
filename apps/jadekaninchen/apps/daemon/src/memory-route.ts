import type http from "node:http";
import type { CompanionService } from "@jadekaninchen/companion";
import type { ConfigStore, ConversationKey } from "@jadekaninchen/core";
import { humanizeError } from "./error-humanizer.js";

export interface MemoryRouteDeps {
  req: http.IncomingMessage;
  method: string;
  pathname: string;
  url: URL;
  store: ConfigStore;
  companion: CompanionService;
  readJsonBody: (req: http.IncomingMessage) => Promise<Record<string, unknown>>;
  json: (status: number, body: unknown) => void;
}

/**
 * Handles all `/api/accounts/:id/memory*` routes and validates account existence first.
 */
export async function handleMemoryRoute(
  deps: MemoryRouteDeps,
): Promise<boolean> {
  const { method, pathname, url, store, companion, req, readJsonBody, json } =
    deps;

  const summarizeMatch = pathname.match(
    /^\/api\/accounts\/([^/]+)\/memory\/([^/]+)\/summarize$/,
  );
  if (summarizeMatch && method === "POST") {
    const id = decodeURIComponent(summarizeMatch[1]);
    const convKey = decodeURIComponent(summarizeMatch[2]) as ConversationKey;
    const account = store.getAccount(id);
    if (!account) {
      json(404, { error: "Account not found" });
      return true;
    }
    const body = await readJsonBody(req);
    const force = typeof body.force === "boolean" ? body.force : true;
    const result = await companion.summarize(id, convKey, { force });
    const files = companion.memory.readEditableFiles(id, convKey);
    if (result.status === "failed_budget") {
      json(429, {
        ok: false,
        error: result.error ?? "Daily background model budget exhausted",
        result,
        files,
        cost: companion.costGuard.getSummary(id),
      });
      return true;
    }
    if (result.status.startsWith("failed_")) {
      const raw =
        result.error ?? `Memory summarization failed (${result.status})`;
      const preset = store.getPreset(account.presetId);
      json(502, {
        ok: false,
        error: raw,
        result,
        files,
        humanError: humanizeError(raw, {
          ...(preset?.brand ? { brand: preset.brand } : {}),
        }),
      });
      return true;
    }
    json(200, { ok: true, result, files });
    return true;
  }

  const listMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/memory$/);
  if (listMatch && method === "GET") {
    const id = decodeURIComponent(listMatch[1]);
    if (!store.getAccount(id)) {
      json(404, { error: "Account not found" });
      return true;
    }
    json(200, { conversations: companion.memory.listConversations(id) });
    return true;
  }

  const convMatch = pathname.match(
    /^\/api\/accounts\/([^/]+)\/memory\/([^/]+)$/,
  );
  if (convMatch) {
    const id = decodeURIComponent(convMatch[1]);
    const convKey = decodeURIComponent(convMatch[2]) as ConversationKey;
    if (!store.getAccount(id)) {
      json(404, { error: "Account not found" });
      return true;
    }
    if (method === "GET") {
      json(200, companion.memory.readEditableFiles(id, convKey));
      return true;
    }
    if (method === "PUT") {
      const body = await readJsonBody(req);
      companion.memory.writeEditableFiles(id, convKey, {
        memoryMd: typeof body.memoryMd === "string" ? body.memoryMd : undefined,
        summaryMd:
          typeof body.summaryMd === "string" ? body.summaryMd : undefined,
      });
      json(200, {
        ok: true,
        ...companion.memory.readEditableFiles(id, convKey),
      });
      return true;
    }
  }

  const recallMatch = pathname.match(
    /^\/api\/accounts\/([^/]+)\/memory\/([^/]+)\/recall$/,
  );
  if (recallMatch && method === "GET") {
    const id = decodeURIComponent(recallMatch[1]);
    const convKey = decodeURIComponent(recallMatch[2]) as ConversationKey;
    if (!store.getAccount(id)) {
      json(404, { error: "Account not found" });
      return true;
    }
    const q = url.searchParams.get("q") ?? "";
    const limit = Number(url.searchParams.get("limit") ?? 6);
    json(200, { snippets: companion.memory.recall(id, convKey, q, limit) });
    return true;
  }

  return false;
}
