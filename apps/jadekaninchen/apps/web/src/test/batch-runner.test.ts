import assert from "node:assert/strict";
import test from "node:test";
import {
  batchErrorMessage,
  runBatch,
  type BatchProgress,
  type BatchTarget,
} from "../lib/batch-runner.ts";

const targets: BatchTarget[] = [
  { id: "a", label: "兔子一号" },
  { id: "b", label: "兔子二号" },
  { id: "c", label: "兔子三号" },
];

test("runBatch starts every target in order and reports 1/3, 2/3, 3/3", async () => {
  const calls: string[] = [];
  const progress: BatchProgress[] = [];

  const result = await runBatch(
    "start",
    targets,
    async (target) => {
      calls.push(target.id);
    },
    (item) => progress.push(item),
  );

  assert.deepEqual(calls, ["a", "b", "c"]);
  assert.deepEqual(result, {
    action: "start",
    done: 3,
    total: 3,
    failures: [],
  });
  assert.deepEqual(
    progress.map((item) => `${item.done}/${item.total}`),
    ["1/3", "2/3", "3/3"],
  );
  assert.ok(
    progress.every(
      (item) => item.action === "start" && item.failures.length === 0,
    ),
  );
});

test("a failed target is isolated and does not abort later targets", async () => {
  const calls: string[] = [];
  const progress: BatchProgress[] = [];

  const result = await runBatch(
    "stop",
    targets,
    async (target) => {
      calls.push(target.id);
      if (target.id === "b") throw new Error("缺少 account_key");
    },
    (item) => progress.push(item),
  );

  assert.deepEqual(calls, ["a", "b", "c"]);
  assert.equal(result.done, 3);
  assert.deepEqual(result.failures, [
    { id: "b", label: "兔子二号", error: "缺少 account_key" },
  ]);
  assert.deepEqual(
    progress.map((item) => item.failures.length),
    [0, 1, 1],
  );
  assert.equal(progress[1].failures[0].id, "b");
  assert.equal(progress[2].failures[0].error, "缺少 account_key");
});

test("runBatch is sequential even when later targets resolve faster", async () => {
  let active = 0;
  let maxActive = 0;
  const started: string[] = [];

  const result = await runBatch("start", targets, async (target) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    started.push(target.id);
    await new Promise<void>((resolve) =>
      setTimeout(resolve, target.id === "a" ? 15 : 1),
    );
    active -= 1;
  });

  assert.equal(maxActive, 1);
  assert.deepEqual(started, ["a", "b", "c"]);
  assert.equal(result.failures.length, 0);
});

test("non-Error rejections still become readable failure rows", async () => {
  const result = await runBatch("start", [targets[0]], async () => {
    throw "plain failure";
  });

  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].error, "plain failure");
  assert.equal(batchErrorMessage(new Error("boom")), "boom");
});
