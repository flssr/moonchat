import type {
  ConversationKey,
  ConversationRuntime,
  HarnessProfileConfig,
  LogEntry,
  RuntimeTurnInput,
  RuntimeTurnResult,
} from "@jadekaninchen/core";
import { ClaudeSessionClient } from "./claude-session-client.js";

export interface ClaudeStreamJsonAdapterOptions {
  profile: HarnessProfileConfig;
  onLog?: (entry: Omit<LogEntry, "ts">) => void;
}

/**
 * Layer 4 Claude Runtime Adapter implementing `ConversationRuntime`.
 * Maintains an isolated `claude -p` subprocess + workspace per `(accountId, conversationKey)`.
 */
export class ClaudeStreamJsonAdapter implements ConversationRuntime {
  readonly type = "claude-stream-json" as const;
  readonly brand = "claude" as const;
  private readonly profile: HarnessProfileConfig;
  private readonly onLog?: (entry: Omit<LogEntry, "ts">) => void;
  private readonly sessions = new Map<string, ClaudeSessionClient>();

  constructor(options: ClaudeStreamJsonAdapterOptions) {
    this.profile = options.profile;
    this.onLog = options.onLog;
  }

  private sessionKey(accountId: string, convKey: ConversationKey): string {
    return `${accountId}::${convKey}`;
  }

  getClientForTesting(
    accountId: string,
    convKey: ConversationKey,
  ): ClaudeSessionClient | undefined {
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
      client = new ClaudeSessionClient({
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
