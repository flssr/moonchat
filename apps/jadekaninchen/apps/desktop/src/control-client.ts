/**
 * Pure HTTP client for the Jadekaninchen local `127.0.0.1` Control API.
 * Phase 2 Electron thin shell consumes ONLY this API — never touches secrets.json,
 * SQLite, MondChat WS, or ACP subprocesses directly.
 */
export interface DesktopControlClientOptions {
  baseUrl?: string;
  controlToken?: string;
  fetchImpl?: typeof fetch;
}

export class DesktopControlClient {
  private readonly baseUrl: string;
  private readonly controlToken: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: DesktopControlClientOptions = {}) {
    const raw = (options.baseUrl ?? "http://127.0.0.1:17890").replace(
      /\/+$/,
      "",
    );
    const parsed = new URL(raw);
    if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(parsed.hostname)) {
      throw new Error(
        `Desktop thin shell only connects to loopback Control API, refused: ${raw}`,
      );
    }
    this.baseUrl = raw;
    this.controlToken = options.controlToken?.trim() ?? "";
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  get url(): string {
    return this.baseUrl;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...(init.headers as Record<string, string> | undefined),
    };
    if (this.controlToken) {
      headers["x-jk-token"] = this.controlToken;
    }
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers,
      signal: init.signal ?? AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!res.ok) {
      const human = data.human as
        | { title?: string; suggestion?: string }
        | undefined;
      const msg = human?.title
        ? `${human.title}：${human.suggestion ?? ""}`
        : String(data.error ?? `HTTP ${res.status}`);
      throw new Error(msg);
    }
    return data as T;
  }

  async apiRequest<T = Record<string, unknown>>(
    method: string,
    apiPath: string,
    body?: unknown,
  ): Promise<T> {
    const cleanMethod = String(method || "GET").toUpperCase();
    if (!["GET", "POST", "PUT", "DELETE", "PATCH"].includes(cleanMethod)) {
      throw new Error(`Unsupported HTTP method: ${cleanMethod}`);
    }
    const cleanPath = String(apiPath || "");
    if (!cleanPath.startsWith("/api/")) {
      throw new Error(
        `Desktop Control API client only allows /api/* paths, refused: ${cleanPath}`,
      );
    }
    return this.request<T>(cleanPath, {
      method: cleanMethod,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  }

  async health(): Promise<{ ok: boolean; pid?: number; version?: string }> {
    return this.request("/api/health");
  }

  async getStatus(): Promise<Record<string, unknown>> {
    return this.request("/api/status");
  }

  async listAccounts(): Promise<{ accounts: Array<Record<string, unknown>> }> {
    return this.request("/api/accounts");
  }

  async addAccount(payload: {
    label: string;
    accountKey: string;
    presetId: string;
    apiBase?: string;
    llmApiKey?: string;
    autoStart?: boolean;
  }): Promise<Record<string, unknown>> {
    return this.request("/api/accounts", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }

  async startAccount(id: string): Promise<Record<string, unknown>> {
    return this.request(`/api/accounts/${encodeURIComponent(id)}/start`, {
      method: "POST",
    });
  }

  async stopAccount(id: string): Promise<Record<string, unknown>> {
    return this.request(`/api/accounts/${encodeURIComponent(id)}/stop`, {
      method: "POST",
    });
  }

  async deleteAccount(id: string): Promise<Record<string, unknown>> {
    return this.request(`/api/accounts/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  }

  async listPresets(): Promise<{ presets: Array<Record<string, unknown>> }> {
    return this.request("/api/presets");
  }

  async savePreset(
    preset: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    return this.request("/api/presets", {
      method: "POST",
      body: JSON.stringify(preset),
    });
  }

  async deletePreset(id: string): Promise<Record<string, unknown>> {
    return this.request(`/api/presets/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  }

  async getMood(accountId: string): Promise<Record<string, unknown>> {
    return this.request(`/api/accounts/${encodeURIComponent(accountId)}/mood`);
  }

  async setMood(
    accountId: string,
    value: number,
    reason?: string,
  ): Promise<Record<string, unknown>> {
    return this.request(`/api/accounts/${encodeURIComponent(accountId)}/mood`, {
      method: "POST",
      body: JSON.stringify({ value, reason }),
    });
  }

  async listMemoryConversations(
    accountId: string,
  ): Promise<{ conversations: string[] }> {
    return this.request(
      `/api/accounts/${encodeURIComponent(accountId)}/memory`,
    );
  }

  async getMemoryFiles(
    accountId: string,
    convKey: string,
  ): Promise<Record<string, unknown>> {
    return this.request(
      `/api/accounts/${encodeURIComponent(accountId)}/memory/${encodeURIComponent(convKey)}`,
    );
  }

  async saveMemoryFiles(
    accountId: string,
    convKey: string,
    patch: { memoryMd?: string; summaryMd?: string },
  ): Promise<Record<string, unknown>> {
    return this.request(
      `/api/accounts/${encodeURIComponent(accountId)}/memory/${encodeURIComponent(convKey)}`,
      {
        method: "PUT",
        body: JSON.stringify(patch),
      },
    );
  }

  async recallMemory(
    accountId: string,
    convKey: string,
    query: string,
    limit = 8,
  ): Promise<{
    snippets: Array<{ source: string; text: string; score?: number }>;
  }> {
    const qs = new URLSearchParams({ q: query, limit: String(limit) });
    return this.request(
      `/api/accounts/${encodeURIComponent(accountId)}/memory/${encodeURIComponent(convKey)}/recall?${qs.toString()}`,
    );
  }

  async getCost(accountId: string): Promise<Record<string, unknown>> {
    return this.request(`/api/accounts/${encodeURIComponent(accountId)}/cost`);
  }

  async getProactive(accountId: string): Promise<Record<string, unknown>> {
    return this.request(
      `/api/accounts/${encodeURIComponent(accountId)}/proactive`,
    );
  }

  async getLogs(
    limit = 120,
    accountId?: string,
  ): Promise<{ logs: Array<Record<string, unknown>> }> {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (accountId) qs.set("accountId", accountId);
    return this.request(`/api/logs?${qs.toString()}`);
  }

  async shutdownDaemon(): Promise<Record<string, unknown>> {
    return this.request("/api/shutdown", { method: "POST" });
  }
}
