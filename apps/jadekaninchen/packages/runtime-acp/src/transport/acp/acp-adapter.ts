import type {
  ConversationKey,
  ConversationRuntime,
  HarnessBrand,
  HarnessProfileConfig,
  LogEntry,
  RuntimeTurnInput,
  RuntimeTurnResult,
} from "@jadekaninchen/core";
import { AcpSessionClient, type AcpDialectHooks } from "./acp-client.js";

export interface AcpAgentAdapterOptions {
  preset: HarnessProfileConfig;
  dialect?: AcpDialectHooks;
  onLog?: (entry: Omit<LogEntry, "ts">) => void;
}

/**
 * Layer 4 ACP Runtime Adapter implementing `ConversationRuntime`.
 * Maintains an isolated ACP subprocess + workspace per `(accountId, conversationKey)`.
 */
export class AcpAgentAdapter implements ConversationRuntime {
  readonly type = "acp" as const;
  readonly brand: HarnessBrand;
  private readonly preset: HarnessProfileConfig;
  private readonly dialect?: AcpDialectHooks;
  private readonly onLog?: (entry: Omit<LogEntry, "ts">) => void;
  private readonly sessions = new Map<string, AcpSessionClient>();

  constructor(options: AcpAgentAdapterOptions) {
    this.preset = options.preset;
    this.brand = options.preset.brand ?? "custom";
    this.dialect = options.dialect;
    this.onLog = options.onLog;
  }

  private sessionKey(accountId: string, convKey: ConversationKey): string {
    return `${accountId}::${convKey}`;
  }

  getClientForTesting(
    accountId: string,
    convKey: ConversationKey,
  ): AcpSessionClient | undefined {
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
      client = new AcpSessionClient({
        preset: this.preset,
        conversationKey: input.conversationKey,
        workspaceDir: input.workspaceDir,
        dialect: this.dialect,
        onLog: this.onLog,
      });
      this.sessions.set(key, client);
    }

    try {
      return await client.runPrompt(input.context, input.tools);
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
