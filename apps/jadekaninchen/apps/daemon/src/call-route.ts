import fs from "node:fs";
import type http from "node:http";
import {
  type CompanionService,
  parseMemoryMarkdown,
} from "@jadekaninchen/companion";
import {
  type AccountManager,
  type ConfigStore,
  type ConversationKey,
  type SendMessageResult,
} from "@jadekaninchen/core";

import { localDate } from "./calls/call-policy.js";

export const CALL_ROUTE_PREFIX = "/api/call/";

const MAX_BODY_BYTES = 32 * 1024;
const MAX_CALL_SECONDS = 24 * 3600;
const MAX_SUMMARY_CHARS = 400;
const MAX_FACTS = 8;
const MAX_FACT_CHARS = 200;
const MAX_QUERY_CHARS = 300;
const MAX_LINE_CHARS = 400;
const MAX_SELF_FACTS = 5;
const RECENT_LINES = 12;
const RECALL_LIMIT = 4;
// The call model's own guess, so it only just passes the mood service's threshold.
const MOOD_CONFIDENCE = 0.7;
const MESSAGE_ID_PREFIX = "call_";
const NOTE_IMPORTANCE = 0.6;

export interface CallRouteDeps {
  req: http.IncomingMessage;
  method: string;
  url: URL;
  store: ConfigStore;
  accountManager: AccountManager;
  companion: CompanionService;
  readJsonBody: (
    req: http.IncomingMessage,
    maxBytes?: number,
  ) => Promise<Record<string, unknown>>;
  json: (status: number, data: unknown) => void;
}

class CallRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function invalid(field: string): CallRequestError {
  return new CallRequestError(400, `Invalid ${field}`);
}

function platformId(value: unknown, field: string): string {
  const text = String(value ?? "");
  if (!/^[1-9]\d{0,18}$/.test(text)) throw invalid(field);
  return text;
}

function boundedText(value: unknown, field: string, max: number): string {
  if (typeof value !== "string") throw invalid(field);
  const clean = value.replace(/\s+/g, " ").trim();
  if (!clean || clean.length > max) throw invalid(field);
  return clean;
}

interface CallTarget {
  accountId: string;
  agentId: string;
  displayName: string;
  userId: string;
  convKey: ConversationKey;
}

function resolveTarget(
  deps: CallRouteDeps,
  agent: unknown,
  user: unknown,
): CallTarget {
  const agentId = platformId(agent, "agent");
  const userId = platformId(user, "user");
  const status = deps.accountManager
    .listStatuses()
    .find((item) => item.runtime.platformAccountId === agentId);
  if (!status) {
    throw new CallRequestError(
      404,
      "No connected account manages this MondChat agent",
    );
  }
  return {
    accountId: status.id,
    agentId,
    displayName: status.runtime.displayName || status.label,
    userId,
    convKey: `dm:${userId}`,
  };
}

function readSelfFacts(file: string): string[] {
  if (!fs.existsSync(file)) return [];
  return parseMemoryMarkdown(fs.readFileSync(file, "utf8"))
    .sort((a, b) => b.importance - a.importance)
    .slice(0, MAX_SELF_FACTS)
    .map((fact) => fact.text);
}

function buildCallContext(
  deps: CallRouteDeps,
  target: CallTarget,
  withMemory: boolean,
) {
  const { memory, mood, persona } = deps.companion;
  const { accountId, convKey } = target;
  const personaId = deps.store.getAccount(accountId)?.persona || "default";
  const { name, content } = persona.getPersona(accountId, personaId);
  const identity = {
    displayName: target.displayName,
    persona: { name, content },
  };
  if (!withMemory) return identity;
  const lines = memory.readRawLines(accountId, convKey);
  const lastInbound = lines.filter((line) => line.dir === "in").at(-1);
  const prompt = memory.buildPromptMemory(
    accountId,
    convKey,
    lastInbound?.text ?? "",
  );
  const { level, toneTag, reason } = mood.getSnapshot(accountId);
  return {
    ...identity,
    mood: { level, toneTag, reason },
    summary: prompt.summary,
    facts: prompt.facts,
    self: readSelfFacts(memory.getConvPaths(accountId, convKey).selfMemoryFile),
    recent: lines.slice(-RECENT_LINES).map((line) => ({
      dir: line.dir,
      ts: line.ts,
      text: line.text.slice(0, MAX_LINE_CHARS),
    })),
    lastMessageAt: lines.at(-1)?.ts || null,
  };
}

function formatDuration(seconds: number): string {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return minutes > 0 ? `${minutes}分${rest}秒` : `${rest}秒`;
}

async function recordCall(
  deps: CallRouteDeps,
  target: CallTarget,
  body: Record<string, unknown>,
): Promise<{ stored: boolean }> {
  const callId = String(body.callId ?? "");
  if (!/^[A-Za-z0-9-]{8,64}$/.test(callId)) throw invalid("callId");
  const startedAt = Date.parse(String(body.startedAt ?? ""));
  if (!Number.isFinite(startedAt)) throw invalid("startedAt");
  const seconds = body.seconds;
  if (
    typeof seconds !== "number" ||
    !Number.isInteger(seconds) ||
    seconds < 0 ||
    seconds > MAX_CALL_SECONDS
  ) {
    throw invalid("seconds");
  }
  const summary = boundedText(body.summary, "summary", MAX_SUMMARY_CHARS);
  const rawFacts = body.facts ?? [];
  if (!Array.isArray(rawFacts) || rawFacts.length > MAX_FACTS) {
    throw invalid("facts");
  }
  const facts = rawFacts.map((fact) =>
    boundedText(fact, "facts", MAX_FACT_CHARS),
  );
  const mood = body.mood as Record<string, unknown> | null | undefined;
  if (
    mood !== undefined &&
    mood !== null &&
    (typeof mood !== "object" || !Number.isFinite(mood.delta))
  ) {
    throw invalid("mood");
  }

  const { accountId, convKey } = target;
  const { memory } = deps.companion;
  const messageId = `${MESSAGE_ID_PREFIX}${callId}`;
  if (
    memory
      .readRawLines(accountId, convKey)
      .some((line) => line.messageId === messageId)
  ) {
    return { stored: false };
  }

  for (const fact of facts) {
    memory.remember(accountId, convKey, fact, {
      source: "extract",
      importance: 0.7,
    });
  }
  const at = new Date(startedAt);
  const time = `${localDate(startedAt)} ${at.toTimeString().slice(0, 5)}`;
  const kind = body.kind === "voice" ? "语音通话" : "视频通话";
  const text = `[${kind} ${time}，${formatDuration(seconds)}] ${summary}`;
  // An entry of its own, so the user finds it on the memory page and can change or delete it.
  memory.remember(accountId, convKey, text, {
    source: "extract",
    importance: NOTE_IMPORTANCE,
  });
  const line: SendMessageResult = {
    messageId,
    conversationId: convKey,
    // Not a platform message: without a sequence it stays out of sync cursors.
    convSeq: "",
    senderId: target.agentId,
    clientMessageId: null,
    text,
    sentAt: new Date(startedAt + seconds * 1000).toISOString(),
    conversationType: "dm",
    conversationRef: target.userId,
    replyTo: null,
  };
  // Last, so a crash before it lets the same call be sent again.
  await deps.companion.recordOutbound(accountId, convKey, line);
  if (mood) {
    deps.companion.mood.applyJudgeDelta(accountId, {
      delta: Number(mood.delta),
      confidence: MOOD_CONFIDENCE,
      reason: typeof mood.reason === "string" ? mood.reason : undefined,
      toneTag: typeof mood.toneTag === "string" ? mood.toneTag : null,
    });
  }
  deps.companion.proactive.recordUserActivity(accountId, convKey);
  // A running agent session only reads memory when it starts. One that is answering right now
  // keeps going: resetting it would lose that reply.
  const answering = deps.accountManager
    .getConversations(accountId)
    .some((item) => item.conversationKey === convKey && item.inFlight);
  if (!answering) {
    await deps.accountManager.resetConversations(accountId, [convKey]);
  }
  return { stored: true };
}

/** Lets the local call program use one agent's memory of one private chat. */
export async function handleCallRoute(deps: CallRouteDeps): Promise<boolean> {
  const { method, url, json } = deps;
  const action = url.pathname.slice(CALL_ROUTE_PREFIX.length);
  try {
    if (method === "GET" && action === "context") {
      const target = resolveTarget(
        deps,
        url.searchParams.get("agent"),
        url.searchParams.get("user"),
      );
      const withMemory = url.searchParams.get("memory") !== "off";
      json(200, buildCallContext(deps, target, withMemory));
      return true;
    }
    if (method === "POST" && (action === "recall" || action === "record")) {
      const body = await deps.readJsonBody(deps.req, MAX_BODY_BYTES);
      const target = resolveTarget(deps, body.agent, body.user);
      if (action === "record") {
        json(200, { ok: true, ...(await recordCall(deps, target, body)) });
        return true;
      }
      const query = boundedText(body.query, "query", MAX_QUERY_CHARS);
      const snippets = await deps.companion.recall(
        target.accountId,
        target.convKey,
        query,
        RECALL_LIMIT,
      );
      json(200, {
        snippets: snippets.map((s) => s.text.slice(0, MAX_LINE_CHARS)),
      });
      return true;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status =
      err instanceof CallRequestError
        ? err.status
        : message.startsWith("Request body exceeds ")
          ? 413
          : 400;
    json(status, { error: message });
    return true;
  }
  return false;
}
