import type { ChatMessage } from "../types.js";
import type { ConversationPeopleDirectory } from "./conversation-people.js";

export interface SenderKind {
  knownAgent: boolean;
  confirmedHuman: boolean;
  unknown: boolean;
}

type SenderDirectory = Pick<
  ConversationPeopleDirectory,
  "isKnownAgent" | "isKnownAgentAccount" | "isConfirmedHuman"
>;

export function classifySender(
  message: Pick<
    ChatMessage,
    "conversationType" | "conversationRef" | "senderId"
  >,
  ownAccountIds: ReadonlySet<string>,
  people: SenderDirectory,
): SenderKind {
  const isRoom: boolean = message.conversationType === "room";
  const knownAgent =
    ownAccountIds.has(message.senderId) ||
    (isRoom
      ? people.isKnownAgent(message.conversationRef, message.senderId)
      : people.isKnownAgentAccount(message.senderId));
  const confirmedHuman =
    isRoom &&
    !knownAgent &&
    people.isConfirmedHuman(message.conversationRef, message.senderId);
  return {
    knownAgent,
    confirmedHuman,
    unknown: isRoom && !knownAgent && !confirmedHuman,
  };
}
