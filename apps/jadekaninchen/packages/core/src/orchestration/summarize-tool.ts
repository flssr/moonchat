import type {
  CompanionPort,
  ConversationKey,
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
