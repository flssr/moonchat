import assert from "node:assert/strict";
import test from "node:test";
import { AuthRequiredError } from "../api.ts";
import {
  buildLogsPath,
  createAppQueryClient,
  createSaveMoodMutationOptions,
  createUpdateConfigLanguageMutationOptions,
  invalidateAccountQueries,
  invalidateCoreQueries,
  mergeMemoryConversations,
  queryKeys,
} from "../queries/index.ts";
import type { ConversationItem, GlobalConfig, MoodResponse } from "../types.ts";

function makeMood(value: number, reason: string | null = null): MoodResponse {
  return {
    mood: {
      value,
      level: value >= 70 ? "good" : "normal",
      toneTag: null,
      reason,
      updatedAt: "2026-12-19T00:00:00.000Z",
    },
    history: [],
  };
}

function makeConversation(conversationKey: string): ConversationItem {
  return {
    conversationKey,
    conversationType: "dm",
    conversationRef: conversationKey,
    unreadCount: 0,
    pendingCount: 0,
    latestSeq: "1",
    lastReadSeq: "1",
    lastActivityAt: null,
    isBacklog: false,
    inFlight: false,
    acpSessionId: null,
    rawCount: 1,
  };
}

function makeConfig(language = "en"): GlobalConfig {
  return {
    controlHost: "127.0.0.1",
    controlPort: 4100,
    timezone: "UTC",
    language,
    defaultApiBase: "https://api.mondchat.com",
    backlogThresholdMs: 60_000,
    debounceMs: 2_000,
    chunkPauseMs: 800,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("buildLogsPath and mergeMemoryConversations handle filters and partial failures", () => {
  assert.equal(buildLogsPath(""), "/api/logs?limit=200");
  assert.equal(buildLogsPath("acc/1"), "/api/logs?limit=200&accountId=acc%2F1");

  assert.deepEqual(
    mergeMemoryConversations(
      ["dm:zoe", "dm:alice"],
      [makeConversation("dm:alice"), makeConversation("room:team")],
    ),
    ["dm:alice", "dm:zoe", "room:team"],
  );
  // If memory endpoint fails and yields [], conversations still populate the list.
  assert.deepEqual(mergeMemoryConversations([], [makeConversation("dm:bob")]), [
    "dm:bob",
  ]);
});

test("saveMood mutation optimistically updates, cancels stale polls, and invalidates on settle", async () => {
  const client = createAppQueryClient(() => {});
  const moodKey = queryKeys.accounts.detail("acc-1", "mood");
  const initial = makeMood(60, "baseline");
  client.setQueryData(moodKey, initial);

  const poll = createDeferred<MoodResponse>();
  const request = createDeferred<void>();
  const requestStarted = createDeferred<void>();
  let aborted = false;
  let sentValue = 0;

  const pollPromise = client
    .fetchQuery({
      queryKey: moodKey,
      queryFn: ({ signal }) => {
        signal.addEventListener("abort", () => {
          aborted = true;
        });
        return poll.promise;
      },
      staleTime: 0,
    })
    .catch(() => undefined);

  const mutation = client.getMutationCache().build(
    client,
    createSaveMoodMutationOptions(client, (variables) => {
      sentValue = variables.value;
      requestStarted.resolve();
      return request.promise;
    }),
  );

  const run = mutation.execute({
    accountId: "acc-1",
    value: 150,
    reason: "celebrate",
  });
  await requestStarted.promise;

  assert.equal(aborted, true);
  assert.equal(sentValue, 100);
  assert.equal(client.getQueryData<MoodResponse>(moodKey)?.mood.value, 100);

  // Even if the older poll resolves late, it must not clobber the optimistic snapshot.
  poll.resolve(makeMood(30, "stale"));
  await pollPromise;
  assert.equal(client.getQueryData<MoodResponse>(moodKey)?.mood.value, 100);

  request.resolve();
  await run;
  assert.equal(client.getQueryState(moodKey)?.isInvalidated, true);
});

test("saveMood mutation rolls back on failure, removes absent entry, and triggers 401 lock", async () => {
  let authEvents = 0;
  const client = createAppQueryClient(() => {
    authEvents += 1;
  });

  const existingKey = queryKeys.accounts.detail("acc-1", "mood");
  const previous = makeMood(55, "before");
  client.setQueryData(existingKey, previous);

  const failing = client.getMutationCache().build(
    client,
    createSaveMoodMutationOptions(client, async () => {
      throw new AuthRequiredError("expired");
    }),
  );
  await assert.rejects(
    failing.execute({ accountId: "acc-1", value: 90, reason: "manual" }),
    AuthRequiredError,
  );
  assert.equal(authEvents, 1);
  assert.deepEqual(client.getQueryData(existingKey), previous);
  assert.equal(client.getQueryState(existingKey)?.isInvalidated, true);

  const emptyKey = queryKeys.accounts.detail("acc-2", "mood");
  const failingEmpty = client.getMutationCache().build(
    client,
    createSaveMoodMutationOptions(client, async () => {
      throw new Error("HTTP 500");
    }),
  );
  await assert.rejects(
    failingEmpty.execute({ accountId: "acc-2", value: 80, reason: "manual" }),
    /HTTP 500/,
  );
  assert.equal(client.getQueryData(emptyKey), undefined);
});

test("updateConfigLanguage mutation preserves fields and rolls back on failure", async () => {
  const client = createAppQueryClient(() => {});
  const original = makeConfig("en");
  client.setQueryData(queryKeys.config, original);

  const pending = createDeferred<void>();
  const requestStarted = createDeferred<void>();
  const mutation = client.getMutationCache().build(
    client,
    createUpdateConfigLanguageMutationOptions(client, () => {
      requestStarted.resolve();
      return pending.promise;
    }),
  );
  const run = mutation.execute("ja");
  await requestStarted.promise;

  assert.deepEqual(client.getQueryData<GlobalConfig>(queryKeys.config), {
    ...original,
    language: "ja",
  });

  pending.reject(new Error("offline"));
  await assert.rejects(run, /offline/);
  assert.deepEqual(
    client.getQueryData<GlobalConfig>(queryKeys.config),
    original,
  );
  assert.equal(client.getQueryState(queryKeys.config)?.isInvalidated, true);
});

test("invalidation helpers scope strictly to core and target account queries", async () => {
  const client = createAppQueryClient(() => {});
  const keys = [
    queryKeys.status,
    queryKeys.presets,
    queryKeys.config,
    queryKeys.personas.samples,
    queryKeys.desktop.meta,
    queryKeys.accounts.detail("acc-1", "conversations"),
    queryKeys.accounts.detail("acc-1", "mood"),
    queryKeys.accounts.detail("acc-2", "mood"),
  ];
  for (const key of keys) {
    client.setQueryData(key, { ok: true });
  }

  await invalidateCoreQueries(client);
  assert.equal(client.getQueryState(queryKeys.status)?.isInvalidated, true);
  assert.equal(client.getQueryState(queryKeys.presets)?.isInvalidated, true);
  assert.equal(client.getQueryState(queryKeys.config)?.isInvalidated, true);
  assert.equal(
    client.getQueryState(queryKeys.personas.samples)?.isInvalidated,
    false,
  );
  assert.equal(
    client.getQueryState(queryKeys.desktop.meta)?.isInvalidated,
    false,
  );

  await invalidateAccountQueries(client, "");
  await invalidateAccountQueries(client, "acc-1");
  assert.equal(
    client.getQueryState(queryKeys.accounts.detail("acc-1", "conversations"))
      ?.isInvalidated,
    true,
  );
  assert.equal(
    client.getQueryState(queryKeys.accounts.detail("acc-1", "mood"))
      ?.isInvalidated,
    true,
  );
  assert.equal(
    client.getQueryState(queryKeys.accounts.detail("acc-2", "mood"))
      ?.isInvalidated,
    false,
  );
});
