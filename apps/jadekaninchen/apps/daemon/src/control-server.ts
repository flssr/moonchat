import { randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import type { CompanionService } from "@jadekaninchen/companion";
import type {
  AccountManager,
  AgentPresetConfig,
  ConfigStore,
  ConversationKey,
} from "@jadekaninchen/core";
import { humanizeError } from "./error-humanizer.js";
import { serveWebPanelStatic } from "./web-panel.js";

export interface ControlHttpServerOptions {
  host?: string;
  port?: number;
  controlToken?: string;
  version?: string;
  webDistDir?: string;
  store: ConfigStore;
  accountManager: AccountManager;
  companion?: CompanionService | null;
  startedAtMs?: number;
  onShutdownRequested?: () => Promise<void>;
}

const ALLOWED_LOOPBACK_HOSTS = new Set([
  "127.0.0.1",
  "localhost",
  "::1",
  "[::1]",
]);
const STATE_CHANGING_METHODS = new Set(["POST", "PUT", "DELETE", "PATCH"]);

function parseHostHeaderHostname(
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

function isAllowedLoopbackOrigin(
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

function safeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function effectivePersonaId(raw: unknown): string {
  if (typeof raw !== "string") return "default";
  const trimmed = raw.trim();
  return trimmed || "default";
}

export class ControlHttpServer {
  readonly controlToken: string;
  readonly version: string;
  private readonly host: string;
  private readonly requestedPort: number;
  private readonly webDistDir?: string;
  private readonly store: ConfigStore;
  private readonly accountManager: AccountManager;
  private readonly companion: CompanionService | null;
  private readonly startedAtMs: number;
  private readonly onShutdownRequested?: () => Promise<void>;
  private server: http.Server | null = null;
  private actualPort = 0;

  constructor(options: ControlHttpServerOptions) {
    const host = options.host ?? "127.0.0.1";
    if (!ALLOWED_LOOPBACK_HOSTS.has(host)) {
      throw new Error(
        `Control API only allows loopback binding (127.0.0.1 / localhost / ::1), got: ${host}`,
      );
    }
    this.controlToken =
      options.controlToken?.trim() || randomBytes(24).toString("hex");
    this.version = options.version?.trim() || "0.0.0";
    this.host = host;
    this.requestedPort = options.port ?? 17890;
    this.webDistDir = options.webDistDir;
    this.store = options.store;
    this.accountManager = options.accountManager;
    this.companion = options.companion ?? null;
    this.startedAtMs = options.startedAtMs ?? Date.now();
    this.onShutdownRequested = options.onShutdownRequested;
  }

  get address(): { host: string; port: number; url: string; token: string } {
    return {
      host: this.host,
      port: this.actualPort,
      url: `http://${this.host}:${this.actualPort}`,
      token: this.controlToken,
    };
  }

  async start(): Promise<{
    host: string;
    port: number;
    url: string;
    token: string;
  }> {
    if (this.server) return this.address;
    const server = http.createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        if (!res.headersSent) {
          res.writeHead(500, {
            "content-type": "application/json; charset=utf-8",
          });
          res.end(
            JSON.stringify({
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        } else if (!res.writableEnded) {
          res.end();
        }
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(this.requestedPort, this.host, () => resolve());
    });
    const addr = server.address() as AddressInfo;
    this.server = server;
    this.actualPort = addr.port;
    return this.address;
  }

  async stop(): Promise<void> {
    const srv = this.server;
    this.server = null;
    if (!srv) return;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  private resolvePersonaDisplayName(
    accountId: string,
    personaId: string,
  ): string {
    if (!this.companion) return personaId;
    try {
      return this.companion.persona.getPersona(accountId, personaId).name;
    } catch {
      return personaId;
    }
  }

  private async resetSessionsAfterPersonaChange(
    accountId: string,
  ): Promise<void> {
    try {
      await this.accountManager.resetConversations(accountId);
    } catch (err) {
      this.accountManager.log({
        level: "warn",
        accountId,
        scope: "persona",
        message: `Failed to reset runtime sessions after persona change: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  private schedulePersonaSwitchAnnouncement(
    accountId: string,
    previousPersonaId: string,
    previousPersonaName: string,
    newPersonaId: string,
    newPersonaName: string,
  ): void {
    setImmediate(() => {
      void (async () => {
        try {
          const includeRooms = this.companion
            ? this.companion.proactive.getAccountConfig(accountId)
                .allowGroupProactive
            : false;
          await this.accountManager.announcePersonaSwitch(accountId, {
            previousPersonaId,
            previousPersonaName,
            newPersonaId,
            newPersonaName,
            includeRooms,
          });
        } catch (err) {
          this.accountManager.log({
            level: "warn",
            accountId,
            scope: "persona",
            message: `Persona switch announcement failed: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      })();
    }).unref?.();
  }

  private async handle(
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> {
    const url = new URL(req.url ?? "/", `http://${this.host}`);
    const pathname = url.pathname;
    const method = (req.method ?? "GET").toUpperCase();

    const json = (status: number, body: unknown) => {
      res.writeHead(status, {
        "content-type": "application/json; charset=utf-8",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        vary: "Origin",
      });
      res.end(JSON.stringify(body));
    };

    // 1. Anti-DNS-rebinding: reject any request whose Host header is not loopback.
    const reqHostname = parseHostHeaderHostname(req.headers.host);
    if (!reqHostname || !ALLOWED_LOOPBACK_HOSTS.has(reqHostname)) {
      json(403, { error: "Forbidden: non-loopback Host header rejected" });
      return;
    }

    // 2. Anti-CSRF / cross-origin guard: reject foreign Origin (and Referer on mutations).
    const originHeader =
      typeof req.headers.origin === "string" ? req.headers.origin.trim() : "";
    if (
      originHeader &&
      !isAllowedLoopbackOrigin(originHeader, this.actualPort)
    ) {
      json(403, { error: "Forbidden: cross-origin request rejected" });
      return;
    }

    if (STATE_CHANGING_METHODS.has(method)) {
      const refererHeader =
        typeof req.headers.referer === "string"
          ? req.headers.referer.trim()
          : "";
      if (
        !originHeader &&
        refererHeader &&
        !isAllowedLoopbackOrigin(refererHeader, this.actualPort)
      ) {
        json(403, { error: "Forbidden: cross-origin Referer rejected" });
        return;
      }
    }

    // S5: Require X-JK-Token on ALL `/api/*` endpoints (both GET and mutations) except `/api/health`.
    if (pathname.startsWith("/api/") && pathname !== "/api/health") {
      const rawToken = req.headers["x-jk-token"];
      const providedToken = typeof rawToken === "string" ? rawToken.trim() : "";
      if (
        !providedToken ||
        !safeTokenEquals(providedToken, this.controlToken)
      ) {
        json(401, { error: "Unauthorized: missing or invalid X-JK-Token" });
        return;
      }
    }

    try {
      // Static React SPA hosting (`apps/web/dist`) with SPA 404 fallback to `index.html`.
      // S5: NEVER embeds controlToken into HTML response!
      if (!pathname.startsWith("/api/") && pathname !== "/api") {
        if (serveWebPanelStatic(method, pathname, res, this.webDistDir)) {
          return;
        }
      }

      if (method === "GET" && pathname === "/api/health") {
        json(200, { ok: true, pid: process.pid, version: this.version });
        return;
      }

      if (pathname === "/api/config") {
        if (method === "GET") {
          json(200, { config: this.store.getGlobalConfig() });
          return;
        }
        if (method === "PUT") {
          const body = await readJsonBody(req);
          const patch: Record<string, unknown> = {};
          if (typeof body.timezone === "string")
            patch.timezone = body.timezone.trim();
          if (typeof body.language === "string")
            patch.language = body.language.trim();
          if (
            typeof body.defaultApiBase === "string" &&
            body.defaultApiBase.trim()
          ) {
            patch.defaultApiBase = body.defaultApiBase
              .trim()
              .replace(/\/+$/, "");
          }
          if (typeof body.workspaceRoot === "string") {
            patch.workspaceRoot = body.workspaceRoot.trim();
          }
          if (
            typeof body.debounceMs === "number" &&
            Number.isFinite(body.debounceMs)
          ) {
            patch.debounceMs = Math.max(0, Math.round(body.debounceMs));
          }
          if (
            typeof body.chunkPauseMs === "number" &&
            Number.isFinite(body.chunkPauseMs)
          ) {
            patch.chunkPauseMs = Math.max(0, Math.round(body.chunkPauseMs));
          }
          if (
            typeof body.backlogThresholdMs === "number" &&
            Number.isFinite(body.backlogThresholdMs)
          ) {
            patch.backlogThresholdMs = Math.max(
              0,
              Math.round(body.backlogThresholdMs),
            );
          }
          const updated = this.store.updateGlobalConfig(patch);
          json(200, { config: updated });
          return;
        }
      }

      if (method === "GET" && pathname === "/api/status") {
        const accounts = this.accountManager.listStatuses().map((item) => ({
          ...item,
          runtime: {
            ...item.runtime,
            humanError: humanizeError(item.runtime.lastError),
          },
        }));
        json(200, {
          ok: true,
          pid: process.pid,
          version: this.version,
          homeDir: this.store.homeDir,
          uptimeSec: (Date.now() - this.startedAtMs) / 1000,
          accounts,
        });
        return;
      }

      if (method === "GET" && pathname === "/api/accounts") {
        // Public views only: account_key is NEVER returned.
        json(200, { accounts: this.store.listAccountPublicViews() });
        return;
      }

      if (method === "POST" && pathname === "/api/accounts") {
        const body = await readJsonBody(req);
        const created = this.store.addAccount({
          id: typeof body.id === "string" ? body.id : undefined,
          label: String(body.label ?? ""),
          apiBase: typeof body.apiBase === "string" ? body.apiBase : undefined,
          presetId: String(body.presetId ?? "opencode-acp"),
          accountKey: String(body.accountKey ?? ""),
          llmApiKey:
            typeof body.llmApiKey === "string" ? body.llmApiKey : undefined,
          enabled: body.enabled !== undefined ? Boolean(body.enabled) : true,
          persona: typeof body.persona === "string" ? body.persona : undefined,
          groupPolicy:
            body.groupPolicy && typeof body.groupPolicy === "object"
              ? (body.groupPolicy as Record<string, unknown>)
              : undefined,
        });

        // Materialize the default sample persona for the active language on account creation
        // so later language switches never alter existing accounts.
        if (
          this.companion &&
          (!created.persona || created.persona === "default")
        ) {
          const requestedLocale =
            typeof body.locale === "string" && body.locale.trim()
              ? body.locale.trim()
              : this.store.getGlobalConfig().language;
          this.companion.persona.ensureDefaultPersona(
            created.id,
            requestedLocale,
          );
        }

        let startError = null;
        if (body.autoStart) {
          try {
            await this.accountManager.startAccount(created.id);
          } catch (err) {
            startError = humanizeError(
              err instanceof Error ? err.message : String(err),
            );
          }
        }
        json(201, { account: created, startError });
        return;
      }

      const accMatch = pathname.match(/^\/api\/accounts\/([^/]+)$/);
      if (accMatch) {
        const id = decodeURIComponent(accMatch[1]);
        if (method === "PUT") {
          const body = await readJsonBody(req);
          const previousActiveId = effectivePersonaId(
            this.store.getAccount(id)?.persona,
          );
          const updated = this.store.updateAccount(id, body);
          const nextActiveId = effectivePersonaId(updated.persona);
          const switched = nextActiveId !== previousActiveId;
          if (switched) {
            await this.resetSessionsAfterPersonaChange(id);
          }
          json(200, { account: updated });
          if (switched) {
            this.schedulePersonaSwitchAnnouncement(
              id,
              previousActiveId,
              this.resolvePersonaDisplayName(id, previousActiveId),
              nextActiveId,
              this.resolvePersonaDisplayName(id, nextActiveId),
            );
          }
          return;
        }
        if (method === "DELETE") {
          await this.accountManager.stopAccount(id);
          const deleted = this.store.deleteAccount(id);
          json(deleted ? 200 : 404, { ok: deleted });
          return;
        }
      }

      const accActionMatch = pathname.match(
        /^\/api\/accounts\/([^/]+)\/(start|stop)$/,
      );
      if (accActionMatch && method === "POST") {
        const id = decodeURIComponent(accActionMatch[1]);
        const action = accActionMatch[2];
        if (action === "start") {
          const status = await this.accountManager.startAccount(id);
          json(200, { ok: true, status });
        } else {
          await this.accountManager.stopAccount(id);
          json(200, { ok: true });
        }
        return;
      }

      // ---- Phase 1 Companion Control APIs (consumed by Web Panel & Phase 2 Desktop) ----
      const moodMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/mood$/);
      if (moodMatch && this.companion) {
        const id = decodeURIComponent(moodMatch[1]);
        if (method === "GET") {
          json(200, {
            mood: this.companion.mood.getSnapshot(id),
            history: this.companion.mood.getHistory(id),
          });
          return;
        }
        if (method === "POST") {
          const body = await readJsonBody(req);
          const value = Number(body.value);
          const reason =
            typeof body.reason === "string" ? body.reason : "manual adjustment";
          const mood = this.companion.mood.setMood(id, value, reason);
          json(200, { ok: true, mood });
          return;
        }
      }

      const costMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/cost$/);
      if (costMatch && method === "GET" && this.companion) {
        const id = decodeURIComponent(costMatch[1]);
        json(200, { cost: this.companion.costGuard.getSummary(id) });
        return;
      }

      const convMatch = pathname.match(
        /^\/api\/accounts\/([^/]+)\/conversations$/,
      );
      if (convMatch && method === "GET") {
        const id = decodeURIComponent(convMatch[1]);
        const runtimeConvs = this.accountManager.getConversations(id);
        const byKey = new Map<string, Record<string, unknown>>();
        for (const c of runtimeConvs) {
          byKey.set(c.conversationKey, { ...c, rawCount: 0 });
        }
        if (this.companion) {
          const proState = this.companion.proactive.getStateSnapshot(id);
          for (const key of this.companion.memory.listConversations(id)) {
            const rawLines = this.companion.memory.readRawLines(
              id,
              key as ConversationKey,
            );
            const lastRaw =
              rawLines.length > 0 ? rawLines[rawLines.length - 1] : null;
            const proConv = proState.conversations[key];
            const existing = byKey.get(key);
            const [type, ...rest] = key.split(":");
            const convType = type === "room" ? "room" : "dm";
            const convRef = rest.join(":");
            const proLastIso = proConv?.lastActivityAt
              ? new Date(proConv.lastActivityAt).toISOString()
              : null;
            const lastActivityAt =
              (existing?.lastActivityAt as string | null) ??
              lastRaw?.ts ??
              proLastIso ??
              null;
            byKey.set(key, {
              conversationKey: key,
              conversationType: existing?.conversationType ?? convType,
              conversationRef: existing?.conversationRef ?? convRef,
              unreadCount: existing?.unreadCount ?? 0,
              pendingCount: existing?.pendingCount ?? 0,
              latestSeq: existing?.latestSeq ?? lastRaw?.convSeq ?? "0",
              lastReadSeq: existing?.lastReadSeq ?? "0",
              lastActivityAt,
              isBacklog:
                Boolean(existing?.isBacklog) || Boolean(lastRaw?.isBacklog),
              inFlight: Boolean(existing?.inFlight),
              acpSessionId: existing?.acpSessionId ?? null,
              rawCount: rawLines.length,
            });
          }
        }
        const conversations = [...byKey.values()].sort((a, b) =>
          String(b.lastActivityAt ?? "").localeCompare(
            String(a.lastActivityAt ?? ""),
          ),
        );
        json(200, { conversations });
        return;
      }

      if (
        method === "GET" &&
        pathname === "/api/personas/samples" &&
        this.companion
      ) {
        json(200, { samples: this.companion.persona.listSamplePersonas() });
        return;
      }

      const personasListMatch = pathname.match(
        /^\/api\/accounts\/([^/]+)\/personas$/,
      );
      if (personasListMatch && method === "GET" && this.companion) {
        const id = decodeURIComponent(personasListMatch[1]);
        const acc = this.store.getAccount(id);
        json(200, {
          current: acc?.persona || "default",
          personas: this.companion.persona.listPersonas(id),
        });
        return;
      }

      const personaItemMatch = pathname.match(
        /^\/api\/accounts\/([^/]+)\/personas\/([^/]+)$/,
      );
      if (personaItemMatch && this.companion) {
        const id = decodeURIComponent(personaItemMatch[1]);
        const personaId = decodeURIComponent(personaItemMatch[2]);
        if (method === "GET") {
          json(200, {
            persona: this.companion.persona.getPersona(id, personaId),
          });
          return;
        }
        if (method === "PUT") {
          const body = await readJsonBody(req);
          const content = String(body.content ?? "");
          if (!content.trim()) {
            throw new Error("Persona content cannot be empty");
          }
          const previousActiveId = effectivePersonaId(
            this.store.getAccount(id)?.persona,
          );
          const saved = this.companion.persona.savePersona(
            id,
            personaId,
            content,
          );
          const activate = Boolean(body.activate);
          if (activate) {
            this.store.updateAccount(id, { persona: saved.id });
          }
          const activeId = activate ? saved.id : previousActiveId;
          const switched = activate && saved.id !== previousActiveId;
          if (personaId === activeId) {
            await this.resetSessionsAfterPersonaChange(id);
          }
          json(200, {
            persona: saved,
            personas: this.companion.persona.listPersonas(id),
          });
          if (switched) {
            this.schedulePersonaSwitchAnnouncement(
              id,
              previousActiveId,
              this.resolvePersonaDisplayName(id, previousActiveId),
              saved.id,
              saved.name || saved.id,
            );
          }
          return;
        }
        if (method === "DELETE") {
          const acc = this.store.getAccount(id);
          if ((acc?.persona || "default") === personaId) {
            throw new Error("Cannot delete the currently active persona");
          }
          const deleted = this.companion.persona.deletePersona(id, personaId);
          json(deleted ? 200 : 404, {
            ok: deleted,
            personas: this.companion.persona.listPersonas(id),
          });
          return;
        }
      }

      const proactiveMatch = pathname.match(
        /^\/api\/accounts\/([^/]+)\/proactive$/,
      );
      if (proactiveMatch && this.companion) {
        const id = decodeURIComponent(proactiveMatch[1]);
        if (method === "GET") {
          json(200, {
            proactive: this.companion.proactive.getStateSnapshot(id),
            config: this.companion.proactive.getAccountConfig(id),
          });
          return;
        }
        if (method === "PUT") {
          const body = await readJsonBody(req);
          const patch: Record<string, unknown> = {};
          if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
          if (typeof body.quietHours === "string")
            patch.quietHours = body.quietHours.trim();
          if (
            typeof body.idleMinutes === "number" &&
            Number.isFinite(body.idleMinutes)
          ) {
            patch.idleMinutes = Math.max(1, Math.round(body.idleMinutes));
          }
          if (
            typeof body.maxPerHourPerConv === "number" &&
            Number.isFinite(body.maxPerHourPerConv)
          ) {
            patch.maxPerHourPerConv = Math.max(
              1,
              Math.round(body.maxPerHourPerConv),
            );
          }
          if (
            typeof body.maxPerDayPerConv === "number" &&
            Number.isFinite(body.maxPerDayPerConv)
          ) {
            patch.maxPerDayPerConv = Math.max(
              1,
              Math.round(body.maxPerDayPerConv),
            );
          }
          if (
            typeof body.accountMaxPerHour === "number" &&
            Number.isFinite(body.accountMaxPerHour)
          ) {
            patch.accountMaxPerHour = Math.max(
              1,
              Math.round(body.accountMaxPerHour),
            );
          }
          if (typeof body.allowGroupSilence === "boolean")
            patch.allowGroupSilence = body.allowGroupSilence;
          if (typeof body.allowGroupProactive === "boolean")
            patch.allowGroupProactive = body.allowGroupProactive;
          const config = this.companion.proactive.updateAccountConfig(
            id,
            patch,
          );
          json(200, {
            ok: true,
            config,
            proactive: this.companion.proactive.getStateSnapshot(id),
          });
          return;
        }
      }

      const memListMatch = pathname.match(/^\/api\/accounts\/([^/]+)\/memory$/);
      if (memListMatch && method === "GET" && this.companion) {
        const id = decodeURIComponent(memListMatch[1]);
        json(200, {
          conversations: this.companion.memory.listConversations(id),
        });
        return;
      }

      const memConvMatch = pathname.match(
        /^\/api\/accounts\/([^/]+)\/memory\/([^/]+)$/,
      );
      if (memConvMatch && this.companion) {
        const id = decodeURIComponent(memConvMatch[1]);
        const convKey = decodeURIComponent(memConvMatch[2]) as ConversationKey;
        if (method === "GET") {
          json(200, this.companion.memory.readEditableFiles(id, convKey));
          return;
        }
        if (method === "PUT") {
          const body = await readJsonBody(req);
          this.companion.memory.writeEditableFiles(id, convKey, {
            memoryMd:
              typeof body.memoryMd === "string" ? body.memoryMd : undefined,
            summaryMd:
              typeof body.summaryMd === "string" ? body.summaryMd : undefined,
          });
          json(200, {
            ok: true,
            ...this.companion.memory.readEditableFiles(id, convKey),
          });
          return;
        }
      }

      const memRecallMatch = pathname.match(
        /^\/api\/accounts\/([^/]+)\/memory\/([^/]+)\/recall$/,
      );
      if (memRecallMatch && method === "GET" && this.companion) {
        const id = decodeURIComponent(memRecallMatch[1]);
        const convKey = decodeURIComponent(
          memRecallMatch[2],
        ) as ConversationKey;
        const q = url.searchParams.get("q") ?? "";
        const limit = Number(url.searchParams.get("limit") ?? 6);
        json(200, {
          snippets: this.companion.memory.recall(id, convKey, q, limit),
        });
        return;
      }

      if (method === "GET" && pathname === "/api/presets") {
        // S5: Never expose plaintext apiKey in presets response.
        const safePresets = this.store.listPresets().map((p) => {
          if (p.type === "direct-llm") {
            const { apiKey, ...rest } = p;
            return { ...rest, hasApiKey: Boolean(apiKey?.trim()) };
          }
          return p;
        });
        json(200, { presets: safePresets });
        return;
      }

      if (method === "POST" && pathname === "/api/presets") {
        const body = await readJsonBody(req);
        const id = String(body.id ?? "").trim();
        const type = body.type === "direct-llm" ? "direct-llm" : "acp";
        const existing = id ? this.store.getPreset(id) : undefined;
        let acpModel: string | undefined;
        if (type === "acp" && body.model !== undefined && body.model !== null) {
          if (typeof body.model !== "string") {
            throw new Error("ACP preset model must be a string");
          }
          acpModel = body.model.trim() || undefined;
        }
        const preset: AgentPresetConfig =
          type === "acp"
            ? {
                id,
                name: String(body.name ?? ""),
                type: "acp",
                description:
                  typeof body.description === "string"
                    ? body.description
                    : undefined,
                command: String(body.command ?? ""),
                args: Array.isArray(body.args) ? body.args.map(String) : [],
                model: acpModel,
                cwd:
                  typeof body.cwd === "string" && body.cwd.trim()
                    ? body.cwd.trim()
                    : undefined,
                env:
                  body.env && typeof body.env === "object"
                    ? (body.env as Record<string, string>)
                    : undefined,
                passEnv: Array.isArray(body.passEnv)
                  ? body.passEnv.map(String)
                  : undefined,
                idleTimeoutMs:
                  typeof body.idleTimeoutMs === "number"
                    ? body.idleTimeoutMs
                    : 45_000,
                totalTimeoutMs:
                  typeof body.totalTimeoutMs === "number"
                    ? body.totalTimeoutMs
                    : 180_000,
                allowInBandFallback: Boolean(body.allowInBandFallback),
              }
            : {
                id,
                name: String(body.name ?? ""),
                type: "direct-llm",
                description:
                  typeof body.description === "string"
                    ? body.description
                    : undefined,
                baseUrl: String(body.baseUrl ?? ""),
                model: String(body.model ?? ""),
                apiKey:
                  typeof body.apiKey === "string" && body.apiKey.trim()
                    ? body.apiKey.trim()
                    : existing?.type === "direct-llm"
                      ? existing.apiKey
                      : undefined,
                apiKeyEnv:
                  typeof body.apiKeyEnv === "string"
                    ? body.apiKeyEnv
                    : "JADEKANINCHEN_LLM_API_KEY",
                timeoutMs:
                  typeof body.timeoutMs === "number" ? body.timeoutMs : 45_000,
                temperature:
                  typeof body.temperature === "number"
                    ? body.temperature
                    : undefined,
                maxTokens:
                  typeof body.maxTokens === "number"
                    ? body.maxTokens
                    : undefined,
              };
        const saved = this.store.upsertPreset(preset);
        if (saved.type === "direct-llm") {
          const { apiKey, ...rest } = saved;
          json(200, {
            preset: { ...rest, hasApiKey: Boolean(apiKey?.trim()) },
          });
        } else {
          json(200, { preset: saved });
        }
        return;
      }

      const presetMatch = pathname.match(/^\/api\/presets\/([^/]+)$/);
      if (presetMatch && method === "DELETE") {
        const id = decodeURIComponent(presetMatch[1]);
        const deleted = this.store.deletePreset(id);
        json(deleted ? 200 : 404, { ok: deleted });
        return;
      }

      if (method === "GET" && pathname === "/api/logs") {
        const limit = Number(url.searchParams.get("limit") ?? 100);
        const accountId = url.searchParams.get("accountId") || undefined;
        json(200, { logs: this.accountManager.getLogs({ limit, accountId }) });
        return;
      }

      if (method === "POST" && pathname === "/api/shutdown") {
        json(200, { ok: true, message: "Shutting down daemon" });
        if (this.onShutdownRequested) {
          setTimeout(() => {
            void this.onShutdownRequested!();
          }, 50).unref?.();
        }
        return;
      }

      json(404, { error: "Not Found" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      json(400, { error: msg, human: humanizeError(msg) });
    }
  }
}

function readJsonBody(
  req: http.IncomingMessage,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 512 * 1024) {
        reject(new Error("Request body exceeds 512KB"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(text) as Record<string, unknown>);
      } catch {
        reject(new Error("Request body is not valid JSON"));
      }
    });
    req.on("error", reject);
  });
}
