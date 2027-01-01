import { getAccountPaths } from "../storage/paths.js";
import {
  parseConversationKey,
  type CompanionPort,
  type ConversationKey,
  type LogEntry,
  type OutboundPriority,
  type TransportPort,
} from "../types.js";
import type { AiToAiGuard } from "./ai-to-ai-guard.js";
import type { ConversationPeopleDirectory } from "./conversation-people.js";
import type {
  ConvQueueState,
  ProactiveTurnResult,
  TurnSuccessOutcome,
} from "./conversation-coordinator-types.js";
import { getOrCreateQueue } from "./conversation-coordinator-helpers.js";
import type { RuntimeGenerationTracker } from "./runtime-generation-tracker.js";
import type { SendOutboundOptions } from "./outbound-sender.js";
import { createMemoryTools } from "./summarize-tool.js";

export interface ProactiveTurnHost {
  isStopped(): boolean;
  queues: Map<ConversationKey, ConvQueueState>;
  aiToAiGuard: AiToAiGuard;
  people: ConversationPeopleDirectory;
  transport: TransportPort;
  accountId: string;
  ownAccountIds: Set<string>;
  companion: CompanionPort;
  homeDir: string;
  workspaceRoot?: string;
  runtimeTracker: RuntimeGenerationTracker;
  scheduleDebounce(convKey: ConversationKey, queue: ConvQueueState): void;
  sendOutbound(
    convKey: ConversationKey,
    text: string,
    options?: SendOutboundOptions,
  ): Promise<{
    sentCount: number;
    messageIds: string[];
    unknownStickers?: string[];
  }>;
  onTurnSuccess?: (
    convKey: ConversationKey,
    outcome?: TurnSuccessOutcome,
  ) => void;
  log(level: LogEntry["level"], scope: string, message: string): void;
}

/**
 * Executes a proactive wake turn (Phase 1 ProactiveEngine) through the same
 * per-conversation serial lock, priority token bucket, and silence semantics.
 */
export async function runProactiveTurn(
  host: ProactiveTurnHost,
  params: ProactiveTurnParams,
): Promise<ProactiveTurnResult> {
  if (host.isStopped()) return { sentCount: 0, skippedBusy: true };
  const queue = getOrCreateQueue(host.queues, params.convKey);
  if (queue.inFlight || queue.pending.length > 0) {
    return { sentCount: 0, skippedBusy: true };
  }

  queue.inFlight = true;
  const { type, ref } = parseConversationKey(params.convKey);
  let sentInTurn = 0;

  try {
    const suppressedByAi =
      !host.aiToAiGuard.isEnabled() ||
      host.aiToAiGuard.remainingTurns(params.convKey, Date.now()) <= 0;
    if (suppressedByAi) {
      const aiOnly = await host.people.isAiOnlyProactiveTarget({
        type,
        ref,
        selfAccountId: host.transport.accountId ?? host.accountId,
        ownAccountIds: host.ownAccountIds,
      });
      if (host.isStopped()) return { sentCount: 0, skippedBusy: true };
      if (aiOnly) {
        return { sentCount: 0, skippedBusy: false, skippedSuppressed: true };
      }
    }
    const baseContext = await host.companion.buildContext({
      accountId: host.accountId,
      selfDisplayName: host.transport.displayName ?? host.accountId,
      conversationKey: params.convKey,
      conversationType: type,
      conversationRef: ref,
      messages: [
        {
          messageId: `proactive_${Date.now()}`,
          conversationId: params.convKey,
          convSeq: "0",
          senderId: "system",
          clientMessageId: null,
          text: params.promptHint,
          sentAt: new Date().toISOString(),
          unreadDelta: 0,
          conversationType: type,
          conversationRef: ref,
          replyTo: null,
        },
      ],
    });
    if (host.isStopped()) return { sentCount: 0, skippedBusy: true };
    const context = {
      ...baseContext,
      isProactive: true,
      people: await host.people.describeConversation(
        params.convKey,
        [],
        host.aiToAiGuard.remainingTurns(params.convKey, Date.now()),
      ),
    };
    const workspaceDir = getAccountPaths(
      host.homeDir,
      host.accountId,
      host.workspaceRoot,
    ).workspaceDirFor(params.convKey);

    const { value: result } = await host.runtimeTracker.runTurn((runtime) =>
      runtime.runTurn({
        accountId: host.accountId,
        conversationKey: params.convKey,
        workspaceDir,
        context,
        tools: {
          getUnread: async () => ({
            conversationKey: params.convKey,
            conversationType: type,
            conversationRef: ref,
            messages: [],
          }),
          sendMessage: async (input) => {
            const res = await host.sendOutbound(params.convKey, input.text, {
              replyToMessageId: input.replyToMessageId,
              priority: params.priority,
              proactive: true,
              viaTool: true,
            });
            sentInTurn += res.sentCount;
            return res;
          },
          ...createMemoryTools(host.companion, host.accountId, params.convKey),
        },
      }),
    );

    if (!result.sentViaTool && !result.silent && result.inBandText?.trim()) {
      const res = await host.sendOutbound(params.convKey, result.inBandText, {
        priority: params.priority,
        proactive: true,
      });
      sentInTurn += res.sentCount;
    }
    host.onTurnSuccess?.(params.convKey, {
      sentCount: sentInTurn,
      viaTool: Boolean(result.sentViaTool),
      proactive: true,
    });
    return { sentCount: sentInTurn, skippedBusy: false };
  } finally {
    queue.inFlight = false;
    if (!host.isStopped() && queue.pending.length > 0) {
      host.scheduleDebounce(params.convKey, queue);
    }
  }
}

export interface ProactiveTurnParams {
  convKey: ConversationKey;
  priority: OutboundPriority;
  promptHint: string;
}
