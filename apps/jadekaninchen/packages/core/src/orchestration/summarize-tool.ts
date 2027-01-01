import type {
  CompanionPort,
  ConversationKey,
  RuntimeToolHandlers,
  SummarizeToolResult,
} from "../types.js";

export function createSummarizeToolHandler(
  companion: CompanionPort,
  accountId: string,
  convKey: ConversationKey,
): (() => Promise<SummarizeToolResult>) | undefined {
  const summarize = companion.summarize;
  if (!summarize) return undefined;
  return async () => {
    try {
      const result = await summarize.call(companion, accountId, convKey, {
        force: true,
      });
      const failed = result.status.startsWith("failed_");
      return {
        ok: !failed,
        compacted: result.compacted,
        status: result.status,
        messagesCompacted: result.messagesCompacted,
        throughSeq: result.throughSeq,
        factsAdded: result.factsAdded,
        remainingUncompacted: result.remainingUncompacted,
        ...(result.summary !== undefined ? { summary: result.summary } : {}),
        ...(result.error !== undefined ? { error: result.error } : {}),
      };
    } catch (err) {
      return {
        ok: false,
        compacted: false,
        status: "failed_llm",
        error: err instanceof Error ? err.message : String(err),
      };
    }
  };
}

/** The optional memory tools of a turn, bound to one conversation. */
export function createMemoryTools(
  companion: CompanionPort,
  accountId: string,
  convKey: ConversationKey,
): Pick<RuntimeToolHandlers, "recall" | "remember" | "summarize"> {
  return {
    recall: companion.recall
      ? (query, limit) => companion.recall!(accountId, convKey, query, limit)
      : undefined,
    remember: companion.remember
      ? (fact, topic) => companion.remember!(accountId, convKey, fact, topic)
      : undefined,
    summarize: createSummarizeToolHandler(companion, accountId, convKey),
  };
}
