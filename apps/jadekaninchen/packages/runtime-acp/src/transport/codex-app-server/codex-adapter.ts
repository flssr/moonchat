import type {
  ConversationKey,
  ConversationRuntime,
  HarnessProfileConfig,
  LogEntry,
  RuntimeTurnInput,
  RuntimeTurnResult,
} from "@jadekaninchen/core";
import { CodexAppServerSessionClient } from "./codex-session-client.js";

export interface CodexAppServerAdapterOptions {
  profile: HarnessProfileConfig;
  onLog?: (entry: Omit<LogEntry, "ts">) => void;
}

/**
 * Layer 4 native Codex App-Server Runtime Adapter implementing `ConversationRuntime`.
 * Maintains an isolated `codex app-server` subprocess + workspace per `(accountId, conversationKey)`.
 */
export class CodexAppServerAdapter implements ConversationRuntime {
  readonly type = "codex-app-server" as const;
  readonly brand = "codex" as const;
  private readonly profile: HarnessProfileConfig;
  private readonly onLog?: (entry: Omit<LogEntry, "ts">) => void;
  private readonly sessions = new Map<string, CodexAppServerSessionClient>();

  constructor(options: CodexAppServerAdapterOptions) {
    this.profile = options.profile;
    this.onLog = options.onLog;
  }

  private sessionKey(accountId: string, convKey: ConversationKey): string {
    return `${accountId}::${convKey}`;
  }

  getClientForTesting(
    accountId: string,
    convKey: ConversationKey,
  ): CodexAppServerSessionClient | undefined {
    return this.sessions.get(this.sessionKey(accountId, convKey));
  }

  getSessionId(accountId: string, convKey: ConversationKey): string | null {
    return (
      this.sessions.get(this.sessionKey(accountId, convKey))
        ?.currentSessionId ?? null
    );
  }

  async runTurn(input: RuntimeTurnInput): Promise<RuntimeTurnResult> {
    const key = this.sessionKey(input.accountId, input.conversationKey);
    let client = this.sessions.get(key);
    if (!client) {
      client = new CodexAppServerSessionClient({
        profile: this.profile,
        conversationKey: input.conversationKey,
        workspaceDir: input.workspaceDir,
        onLog: this.onLog,
      });
      this.sessions.set(key, client);
    }

    try {
      return await client.runTurn(input.context, input.tools);
    } catch (err) {
      // Tear down unhealthy session cleanly (no retry!).
      await client.terminate().catch(() => {
        // Ignore teardown errors when propagating the primary turn failure.
      });
      this.sessions.delete(key);
      throw err;
    }
  }

  async resetConversation(
    accountId: string,
    conversationKey: ConversationKey,
  ): Promise<void> {
    const key = this.sessionKey(accountId, conversationKey);
    const client = this.sessions.get(key);
    if (client) {
      this.sessions.delete(key);
      await client.terminate();
    }
  }

  async shutdown(): Promise<void> {
    const clients = [...this.sessions.values()];
    this.sessions.clear();
    await Promise.all(
      clients.map((c) =>
        c.terminate().catch(() => {
          // Best-effort cleanup across all sessions during shutdown.
        }),
      ),
    );
  }
}
