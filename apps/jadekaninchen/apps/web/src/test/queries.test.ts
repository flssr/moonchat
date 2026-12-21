import assert from "node:assert/strict";
import test from "node:test";
import { AuthRequiredError } from "../api.ts";
import {
  buildLogsPath,
  clearAuthenticatedQueries,
  createAppQueryClient,
  createSaveMoodMutationOptions,
  createUpdateConfigLanguageMutationOptions,
  fetchAccountMood,
  invalidateAccountQueries,
  invalidateAuthenticatedQueries,
  invalidateCoreQueries,
  isMoodSaveInFlight,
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

test("saveMood and updateConfigLanguage roll back non-401 errors and never repopulate evicted 401 caches", async () => {
  let authEvents = 0;
  const client = createAppQueryClient(() => {
    authEvents += 1;
    clearAuthenticatedQueries(client);
  });

  const existingKey = queryKeys.accounts.detail("acc-1", "mood");
  client.setQueryData(existingKey, makeMood(55, "before"));
  client.setQueryData(queryKeys.config, makeConfig("en"));

  const unauthorizedMood = client.getMutationCache().build(
    client,
    createSaveMoodMutationOptions(client, async () => {
      throw new AuthRequiredError("expired");
    }),
  );
  await assert.rejects(
    unauthorizedMood.execute({
      accountId: "acc-1",
      value: 90,
      reason: "manual",
    }),
    AuthRequiredError,
  );
  assert.equal(authEvents, 1);
  // Mutation onError/onSettled must not restore or invalidate data evicted by 401 lock.
  assert.equal(client.getQueryData(existingKey), undefined);
  assert.equal(client.getQueryState(existingKey), undefined);

  client.setQueryData(queryKeys.config, makeConfig("en"));
  const unauthorizedConfig = client.getMutationCache().build(
    client,
    createUpdateConfigLanguageMutationOptions(client, async () => {
      throw new AuthRequiredError("expired");
    }),
  );
  await assert.rejects(unauthorizedConfig.execute("ja"), AuthRequiredError);
  assert.equal(authEvents, 2);
  assert.equal(client.getQueryData(queryKeys.config), undefined);
  assert.equal(client.getQueryState(queryKeys.config), undefined);

  const serverErrorKey = queryKeys.accounts.detail("acc-3", "mood");
  const previous = makeMood(55, "before");
  client.setQueryData(serverErrorKey, previous);
  const failingExisting = client.getMutationCache().build(
    client,
    createSaveMoodMutationOptions(client, async () => {
      throw new Error("HTTP 500");
    }),
  );
  await assert.rejects(
    failingExisting.execute({
      accountId: "acc-3",
      value: 90,
      reason: "manual",
    }),
    /HTTP 500/,
  );
  assert.deepEqual(client.getQueryData(serverErrorKey), previous);
  assert.equal(client.getQueryState(serverErrorKey)?.isInvalidated, true);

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

test("saveMood guards against slow-POST refetches and overlapping double saves", async () => {
  const client = createAppQueryClient(() => {});
  const moodKey = queryKeys.accounts.detail("acc-guard", "mood");
  client.setQueryData(moodKey, makeMood(60, "baseline"));

  const first = createDeferred<void>();
  const second = createDeferred<void>();
  const firstStarted = createDeferred<void>();
  const secondStarted = createDeferred<void>();

  const m1 = client.getMutationCache().build(
    client,
    createSaveMoodMutationOptions(client, () => {
      firstStarted.resolve();
      return first.promise;
    }),
  );
  const m2 = client.getMutationCache().build(
    client,
    createSaveMoodMutationOptions(client, () => {
      secondStarted.resolve();
      return second.promise;
    }),
  );

  const run1 = m1.execute({
    accountId: "acc-guard",
    value: 80,
    reason: "first",
  });
  await firstStarted.promise;
  assert.equal(isMoodSaveInFlight(client, "acc-guard"), true);
  assert.equal(client.getQueryData<MoodResponse>(moodKey)?.mood.value, 80);

  // A poll starting during the slow POST must return the optimistic snapshot.
  const stalePoll = await fetchAccountMood(client, "acc-guard", async () =>
    makeMood(60, "server-stale"),
  );
  assert.equal(stalePoll.mood.value, 80);

  const run2 = m2.execute({
    accountId: "acc-guard",
    value: 92,
    reason: "second",
  });
  await secondStarted.promise;
  assert.equal(client.getQueryData<MoodResponse>(moodKey)?.mood.value, 92);

  // Older save failing must neither clobber the newer save nor trigger early invalidation.
  first.reject(new Error("first failed"));
  await assert.rejects(run1, /first failed/);
  assert.equal(client.getQueryData<MoodResponse>(moodKey)?.mood.value, 92);
  assert.equal(isMoodSaveInFlight(client, "acc-guard"), true);
  assert.equal(client.getQueryState(moodKey)?.isInvalidated, false);

  second.resolve();
  await run2;
  assert.equal(isMoodSaveInFlight(client, "acc-guard"), false);
  assert.equal(client.getQueryState(moodKey)?.isInvalidated, true);
});

test("saveMood burst double-save restores the pre-burst baseline when both saves fail", async () => {
  const client = createAppQueryClient(() => {});
  const moodKey = queryKeys.accounts.detail("acc-burst", "mood");
  const baseline = makeMood(60, "baseline");
  client.setQueryData(moodKey, baseline);

  const first = createDeferred<void>();
  const second = createDeferred<void>();
  const firstStarted = createDeferred<void>();
  const secondStarted = createDeferred<void>();

  const m1 = client.getMutationCache().build(
    client,
    createSaveMoodMutationOptions(client, () => {
      firstStarted.resolve();
      return first.promise;
    }),
  );
  const m2 = client.getMutationCache().build(
    client,
    createSaveMoodMutationOptions(client, () => {
      secondStarted.resolve();
      return second.promise;
    }),
  );

  const run1 = m1.execute({
    accountId: "acc-burst",
    value: 80,
    reason: "first",
  });
  await firstStarted.promise;
  const run2 = m2.execute({
    accountId: "acc-burst",
    value: 92,
    reason: "second",
  });
  await secondStarted.promise;

  first.reject(new Error("first failed"));
  await assert.rejects(run1, /first failed/);
  assert.equal(client.getQueryData<MoodResponse>(moodKey)?.mood.value, 92);

  second.reject(new Error("second failed"));
  await assert.rejects(run2, /second failed/);
  assert.deepEqual(client.getQueryData(moodKey), baseline);
  assert.equal(isMoodSaveInFlight(client, "acc-burst"), false);
  assert.equal(client.getQueryState(moodKey)?.isInvalidated, true);
});

test("clearAuthenticatedQueries and invalidateAuthenticatedQueries scope lock and unlock cleanly", async () => {
  const client = createAppQueryClient(() => {});
  const authKeys = [
    queryKeys.status,
    queryKeys.presets,
    queryKeys.config,
    queryKeys.personas.samples,
    queryKeys.accounts.detail("acc-1", "mood"),
    queryKeys.logs(""),
  ];
  for (const key of authKeys) {
    client.setQueryData(key, { ok: true });
  }
  client.setQueryData(queryKeys.desktop.meta, { version: "1.0.0" });

  let aborted = false;
  const inflight = createDeferred<unknown>();
  const pendingFetch = client
    .fetchQuery({
      queryKey: queryKeys.accounts.detail("acc-1", "cost"),
      queryFn: ({ signal }) => {
        signal.addEventListener("abort", () => {
          aborted = true;
        });
        return inflight.promise;
      },
      staleTime: 0,
    })
    .catch(() => undefined);

  clearAuthenticatedQueries(client);
  inflight.resolve({ cost: null });
  await pendingFetch;

  assert.equal(aborted, true);
  for (const key of authKeys) {
    assert.equal(client.getQueryData(key), undefined);
  }
  assert.deepEqual(client.getQueryData(queryKeys.desktop.meta), {
    version: "1.0.0",
  });

  // Unlock invalidates core, account, and log caches together.
  const unlockKeys = [
    queryKeys.presets,
    queryKeys.config,
    queryKeys.personas.samples,
    queryKeys.accounts.detail("acc-1", "mood"),
    queryKeys.logs("acc-1"),
  ];
  for (const key of unlockKeys) {
    client.setQueryData(key, { ok: true });
  }
  await invalidateAuthenticatedQueries(client);
  for (const key of unlockKeys) {
    assert.equal(client.getQueryState(key)?.isInvalidated, true);
  }
  assert.equal(
    client.getQueryState(queryKeys.desktop.meta)?.isInvalidated,
    false,
  );
});
