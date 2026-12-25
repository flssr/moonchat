import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { getAccountPaths } from "@jadekaninchen/core";
import { JadekaninchenDaemon } from "../daemon.js";

const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

async function withDaemon(
  run: (ctx: {
    homeDir: string;
    url: string;
    headers: Record<string, string>;
    daemon: JadekaninchenDaemon;
  }) => Promise<void>,
): Promise<void> {
  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-cover-route-"));
  const daemon = new JadekaninchenDaemon({
    homeDir,
    host: "127.0.0.1",
    port: 0,
    autoStartAccounts: false,
    writePidFile: false,
    proactiveTickMs: 0,
  });
  const address = await daemon.start();
  try {
    await run({
      homeDir,
      url: address.url,
      headers: {
        "content-type": "application/json",
        "x-jk-token": address.token,
      },
      daemon,
    });
  } finally {
    await daemon.stop();
    fs.rmSync(homeDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 80,
    });
  }
}

describe("Persona cover and list routes", () => {
  it("returns 404 for unknown accounts without creating persona directories", async () => {
    await withDaemon(async ({ homeDir, url, headers }) => {
      const missingPersonasDir = getAccountPaths(
        homeDir,
        "missing",
      ).personasDir;

      const listRes = await fetch(`${url}/api/accounts/missing/personas`, {
        headers,
      });
      assert.equal(listRes.status, 404);
      assert.equal(fs.existsSync(missingPersonasDir), false);

      const getRes = await fetch(
        `${url}/api/accounts/missing/personas/default/cover`,
        { headers },
      );
      assert.equal(getRes.status, 404);

      const putRes = await fetch(
        `${url}/api/accounts/missing/personas/default/cover`,
        {
          method: "PUT",
          headers,
          body: JSON.stringify({
            dataBase64: PNG_BYTES.toString("base64"),
            ext: "png",
          }),
        },
      );
      assert.equal(putRes.status, 404);
      assert.equal(fs.existsSync(missingPersonasDir), false);

      const deleteRes = await fetch(
        `${url}/api/accounts/missing/personas/default/cover`,
        { method: "DELETE", headers },
      );
      assert.equal(deleteRes.status, 404);
    });
  });

  it("seeds default plus presets, validates uploads, and serves covers with nosniff", async () => {
    await withDaemon(async ({ url, headers, daemon }) => {
      daemon.store.addAccount({
        id: "acc1",
        label: "Legacy",
        presetId: "opencode-acp",
        accountKey: "test-key",
        persona: "default",
      });

      const listRes = await fetch(`${url}/api/accounts/acc1/personas`, {
        headers,
      });
      assert.equal(listRes.status, 200);
      const listBody = (await listRes.json()) as {
        current: string;
        personas: Array<{ id: string }>;
      };
      assert.equal(listBody.current, "default");
      assert.deepEqual(
        listBody.personas.map((p) => p.id),
        ["claude", "deepseek", "gemini", "gpt", "default"],
      );

      const badBase64Res = await fetch(
        `${url}/api/accounts/acc1/personas/custom/cover`,
        {
          method: "PUT",
          headers,
          body: JSON.stringify({ dataBase64: "not!base64", ext: "png" }),
        },
      );
      assert.equal(badBase64Res.status, 400);

      const spoofRes = await fetch(
        `${url}/api/accounts/acc1/personas/custom/cover`,
        {
          method: "PUT",
          headers,
          body: JSON.stringify({
            dataBase64: PNG_BYTES.toString("base64"),
            ext: "jpg",
          }),
        },
      );
      assert.equal(spoofRes.status, 400);

      const oversized = Buffer.alloc(8 * 1024 * 1024 + 1);
      PNG_BYTES.copy(oversized);
      const tooLargeRes = await fetch(
        `${url}/api/accounts/acc1/personas/custom/cover`,
        {
          method: "PUT",
          headers,
          body: JSON.stringify({
            dataBase64: oversized.toString("base64"),
            ext: "png",
          }),
        },
      );
      assert.equal(tooLargeRes.status, 413);

      const encodedWithWhitespace = PNG_BYTES.toString("base64").replace(
        /(.{4})/g,
        "$1\n",
      );
      const uploadRes = await fetch(
        `${url}/api/accounts/acc1/personas/custom/cover`,
        {
          method: "PUT",
          headers,
          body: JSON.stringify({
            dataBase64: encodedWithWhitespace,
            ext: "png",
          }),
        },
      );
      assert.equal(uploadRes.status, 200);

      const coverRes = await fetch(
        `${url}/api/accounts/acc1/personas/custom/cover`,
        { headers },
      );
      assert.equal(coverRes.status, 200);
      assert.equal(coverRes.headers.get("content-type"), "image/png");
      assert.equal(coverRes.headers.get("x-content-type-options"), "nosniff");
      assert.deepEqual(Buffer.from(await coverRes.arrayBuffer()), PNG_BYTES);

      const deleteRes = await fetch(
        `${url}/api/accounts/acc1/personas/custom/cover`,
        { method: "DELETE", headers },
      );
      assert.equal(deleteRes.status, 200);
    });
  });
});
