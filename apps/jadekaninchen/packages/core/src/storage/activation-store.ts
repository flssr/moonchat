import { readJsonSafe, writeJsonAtomic } from "./atomic-fs.js";
import { getAccountPaths } from "./paths.js";

export interface AccountActivationRecord {
  firstReplyAt: string | null;
  firstReplyConversationKey: string | null;
  firstReplyViaTool: boolean | null;
  updatedAt: string;
}

export interface FirstReplyParams {
  at: string;
  conversationKey: string;
  viaTool: boolean;
}

export function emptyActivationRecord(): AccountActivationRecord {
  return {
    firstReplyAt: null,
    firstReplyConversationKey: null,
    firstReplyViaTool: null,
    updatedAt: "",
  };
}

export function readActivation(
  homeDir: string,
  accountId: string,
): AccountActivationRecord {
  const raw = readJsonSafe<Partial<AccountActivationRecord>>(
    getAccountPaths(homeDir, accountId).activationFile,
    {},
  );
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return emptyActivationRecord();
  }
  return {
    firstReplyAt:
      typeof raw.firstReplyAt === "string" && raw.firstReplyAt.trim()
        ? raw.firstReplyAt
        : null,
    firstReplyConversationKey:
      typeof raw.firstReplyConversationKey === "string"
        ? raw.firstReplyConversationKey
        : null,
    firstReplyViaTool:
      typeof raw.firstReplyViaTool === "boolean" ? raw.firstReplyViaTool : null,
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt : "",
  };
}

/**
 * Persists only the first real outbound reply fact; later replies never
 * overwrite the recorded time or conversation.
 */
export function recordFirstReply(
  homeDir: string,
  accountId: string,
  params: FirstReplyParams,
): AccountActivationRecord {
  const existing = readActivation(homeDir, accountId);
  if (existing.firstReplyAt) return existing;
  const next: AccountActivationRecord = {
    firstReplyAt: params.at,
    firstReplyConversationKey: params.conversationKey,
    firstReplyViaTool: params.viaTool,
    updatedAt: params.at,
  };
  writeJsonAtomic(getAccountPaths(homeDir, accountId).activationFile, next);
  return next;
}
