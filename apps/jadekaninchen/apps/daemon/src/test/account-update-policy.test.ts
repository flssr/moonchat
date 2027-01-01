import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { AccountManager, ConfigStore } from "@jadekaninchen/core";
import { AccountUpdateController } from "../account-update-controller.js";

describe("AccountUpdateController groupPolicy hot update", () => {
  it("applies groupPolicy changes to a running account without reloading its runtime", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-update-policy-"));
    try {
      const store = new ConfigStore(tmpDir);
      store.addAccount({
        id: "acc1",
        label: "Bunny",
        presetId: "opencode",
        accountKey: "secret-key",
      });
      let running = true;
      let reloads = 0;
      const applied: Array<{
        id: string;
        policy: {
          aiChatEnabled?: boolean;
          aiChatMaxTurns?: number;
          requireMentionOrReply: boolean;
        };
      }> = [];
      const accountManager = {
        getAccountStatus: () => ({ running }),
        updateAccountGroupPolicy: (
          id: string,
          policy: {
            aiChatEnabled?: boolean;
            aiChatMaxTurns?: number;
            requireMentionOrReply: boolean;
          },
        ) => {
          applied.push({ id, policy });
        },
        reloadAccountRuntime: async () => {
          reloads += 1;
          return { runtimeReloaded: true, resetSessions: 0 };
        },
      } as unknown as AccountManager;
      const controller = new AccountUpdateController({
        store,
        accountManager,
        resetSessionsAfterPersonaChange: async () => {},
      });

      const updated = await controller.updateAccount("acc1", {
        groupPolicy: { aiChatEnabled: false, aiChatMaxTurns: 3 },
      });
      assert.equal(updated.runtimeReloaded, false);
      assert.equal(reloads, 0);
      assert.equal(applied.length, 1);
      assert.equal(applied[0].id, "acc1");
      assert.equal(applied[0].policy.aiChatEnabled, false);
      assert.equal(applied[0].policy.aiChatMaxTurns, 3);
      assert.equal(applied[0].policy.requireMentionOrReply, true);

      await controller.updateAccount("acc1", { label: "Bunny2" });
      assert.equal(
        applied.length,
        1,
        "unrelated updates must not reapply policy",
      );

      running = false;
      await controller.updateAccount("acc1", {
        groupPolicy: { aiChatEnabled: true },
      });
      assert.equal(
        applied.length,
        1,
        "stopped accounts read fresh policy on next start",
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
