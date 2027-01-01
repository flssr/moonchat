import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import {
  AntigravityHarnessAdapter,
  CodexHarnessAdapter,
  collapseAntigravityModelFamilies,
  createDshIsolatedPatchArgs,
  DshHarnessAdapter,
  formatDshModelFriendlyId,
  isAntigravityPlaceholderModel,
  mapDshEffortFromWire,
  mapDshEffortToWire,
  OpenCodeHarnessAdapter,
  parseDshModelTuple,
  parseOpenCodeModelListing,
  readDshConfiguredModelHint,
  resolveAntigravityWireModel,
  resolveDshWireModel,
} from "../index.js";

describe("OpenCode brand dialect, model listing, probe, and error classification", () => {
  it("parses 1.x `opencode models --verbose` with variants into structured options", () => {
    const sample = [
      "openai/gpt-5",
      "{",
      '  "name": "GPT-5",',
      '  "variants": {',
      '    "low": {},',
      '    "high": {}',
      "  }",
      "}",
      "deepseek/deepseek-chat — window 128K",
      "{}",
      "not-a-model-line",
    ].join("\n");

    const parsed = parseOpenCodeModelListing(sample);
    assert.equal(parsed.length, 2);
    assert.equal(parsed[0].id, "openai/gpt-5");
    assert.equal(parsed[0].provider, "openai");
    assert.equal(parsed[0].displayName, "GPT-5");
    assert.deepEqual(
      parsed[0].efforts?.map((e) => e.value),
      ["default", "low", "high"],
    );
    assert.equal(parsed[1].id, "deepseek/deepseek-chat");
    assert.equal(parsed[1].provider, "deepseek");
  });

  it("probes missing / auth-needed / ready states and classifies OpenCode errors", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-opencode-probe-"));
    try {
      const adapter = new OpenCodeHarnessAdapter();
      const missing = await adapter.probe(
        {
          id: "opencode",
          brand: "opencode",
          builtin: true,
          name: "OpenCode",
          commandOverride: path.join(tmpDir, "missing-opencode"),
        },
        { env: { PATH: "" } },
      );
      assert.equal(missing.availability, "not_installed");
      assert.equal(missing.remediation?.loginCommand, "opencode auth login");

      const fakeCli = path.join(tmpDir, "fake-opencode.js");
      fs.writeFileSync(fakeCli, 'console.log("opencode 2.0.21");\n', "utf8");

      const needsAuth = await adapter.probe(
        {
          id: "opencode",
          brand: "opencode",
          builtin: true,
          name: "OpenCode",
          commandOverride: process.execPath,
        },
        {
          env: {
            HOME: tmpDir,
            USERPROFILE: tmpDir,
            XDG_DATA_HOME: tmpDir,
            XDG_CONFIG_HOME: tmpDir,
          },
        },
      );
      assert.equal(needsAuth.availability, "needs_auth");
      assert.equal(needsAuth.authStatus, "unauthenticated");

      const opencodeKeyReady = await adapter.probe(
        {
          id: "opencode",
          brand: "opencode",
          builtin: true,
          name: "OpenCode",
          commandOverride: process.execPath,
        },
        {
          env: {
            HOME: tmpDir,
            USERPROFILE: tmpDir,
            XDG_DATA_HOME: tmpDir,
            XDG_CONFIG_HOME: tmpDir,
            OPENCODE_API_KEY: "oc-test",
          },
        },
      );
      assert.equal(opencodeKeyReady.availability, "unverified");
      assert.equal(opencodeKeyReady.authStatus, "authenticated");
      assert.match(opencodeKeyReady.authDetail ?? "", /OPENCODE_API_KEY/);

      const configDir = path.join(tmpDir, "opencode");
      fs.mkdirSync(configDir, { recursive: true });
      const configPath = path.join(configDir, "opencode.jsonc");
      fs.writeFileSync(configPath, "{}\n", "utf8");
      const emptyConfigNeedsAuth = await adapter.probe(
        {
          id: "opencode",
          brand: "opencode",
          builtin: true,
          name: "OpenCode",
          commandOverride: process.execPath,
        },
        {
          env: {
            HOME: tmpDir,
            USERPROFILE: tmpDir,
            XDG_DATA_HOME: tmpDir,
            XDG_CONFIG_HOME: tmpDir,
          },
        },
      );
      assert.equal(emptyConfigNeedsAuth.availability, "needs_auth");

      fs.writeFileSync(
        configPath,
        '{\n  "providers": {\n    "magpie": { "name": "Magpie" }\n  }\n}\n',
        "utf8",
      );
      const configReady = await adapter.probe(
        {
          id: "opencode",
          brand: "opencode",
          builtin: true,
          name: "OpenCode",
          commandOverride: process.execPath,
        },
        {
          env: {
            HOME: tmpDir,
            USERPROFILE: tmpDir,
            XDG_DATA_HOME: tmpDir,
            XDG_CONFIG_HOME: tmpDir,
          },
        },
      );
      assert.equal(configReady.availability, "unverified");
      assert.equal(configReady.authStatus, "authenticated");
      assert.match(configReady.authDetail ?? "", /opencode\.jsonc/);

      const ready = await adapter.probe(
        {
          id: "opencode",
          brand: "opencode",
          builtin: true,
          name: "OpenCode",
          commandOverride: process.execPath,
        },
        {
          env: {
            HOME: tmpDir,
            USERPROFILE: tmpDir,
            DEEPSEEK_API_KEY: "sk-test",
          },
        },
      );
      assert.equal(ready.availability, "unverified");
      assert.equal(ready.authStatus, "authenticated");
      assert.match(ready.authDetail ?? "", /DEEPSEEK_API_KEY/);

      assert.equal(
        adapter.classifyError("provider.quota exceeded")?.code,
        "harness_quota_or_rate_limit",
      );
      assert.equal(
        adapter.classifyError("API key missing")?.code,
        "harness_auth_required",
      );
      assert.equal(
        adapter.classifyError("ACP agent does not offer model foo")?.code,
        "harness_model_unavailable",
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("surfaces session effort options on OpenCode 2.x ACP fallback", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-opencode-acp-"));
    try {
      const mockAcp = path.join(tmpDir, "mock-opencode-acp.mjs");
      fs.writeFileSync(
        mockAcp,
        [
          'import readline from "node:readline";',
          'if (process.argv.includes("models")) process.exit(1);',
          "const rl = readline.createInterface({ input: process.stdin });",
          'rl.on("line", (line) => {',
          "  const msg = JSON.parse(line);",
          '  if (msg.method === "initialize") {',
          '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "OpenCode", version: "2.4.1" } } }) + "\\n");',
          '  } else if (msg.method === "session/new") {',
          '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "s1", configOptions: [',
          '      { id: "model", category: "model", currentValue: "magpie/deepseek", options: [{ value: "magpie/deepseek", name: "DeepSeek" }] },',
          '      { id: "effort", category: "thought_level", currentValue: "default", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }, { value: "default", name: "Default" }] }',
          '    ] } }) + "\\n");',
          "  }",
          "});",
        ].join("\n"),
        "utf8",
      );

      const adapter = new OpenCodeHarnessAdapter();
      const discovered = await adapter.discoverModels({
        id: "opencode",
        brand: "opencode",
        builtin: true,
        name: "OpenCode",
        commandOverride: process.execPath,
        argsOverride: [mockAcp],
      });
      assert.equal(discovered.source, "session");
      assert.equal(discovered.models.length, 1);
      assert.equal(discovered.models[0].defaultEffort, "default");
      assert.deepEqual(
        discovered.models[0].efforts?.map((e) => e.value),
        ["low", "high", "default"],
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("DSH brand JSON tuple mapping, effort translation, isolated patch, and errors", () => {
  it("converts JSON tuple wire IDs to friendly provider/model and resolves back bidirectionally", () => {
    const wireChat = '["deepseek-official","deepseek-chat"]';
    const wireFlash = '["deepseek-official","deepseek-flash"]';

    assert.deepEqual(parseDshModelTuple(wireChat), [
      "deepseek-official",
      "deepseek-chat",
    ]);
    assert.deepEqual(formatDshModelFriendlyId(wireChat), {
      id: "deepseek-official/deepseek-chat",
      provider: "deepseek-official",
      displayName: "deepseek-chat",
    });

    const entries = [{ value: wireChat }, { value: wireFlash }];
    assert.equal(
      resolveDshWireModel("deepseek-official/deepseek-chat", entries),
      wireChat,
    );
    assert.equal(resolveDshWireModel("deepseek-chat", entries), wireChat);
    // Retired model automatically resolves to its listed successor tuple.
    assert.equal(
      resolveDshWireModel("deepseek-official/deepseek-v4-flash", entries),
      wireFlash,
    );

    assert.equal(mapDshEffortToWire("default"), "");
    assert.equal(mapDshEffortToWire("high"), "high");
    assert.deepEqual(mapDshEffortFromWire(""), {
      value: "default",
      label: "Default",
    });
  });

  it("writes isolated temp --patch and reads cordis.patch.yml default model hint", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-dsh-dialect-"));
    try {
      const patchArgs = createDshIsolatedPatchArgs(tmpDir);
      assert.equal(patchArgs[0], "--patch");
      const patchJson = JSON.parse(
        fs.readFileSync(patchArgs[1], "utf8"),
      ) as Array<{
        id: string;
        config?: { root?: string };
        disabled?: boolean;
      }>;
      assert.equal(patchJson[0].id, "session-persistence-jsonl");
      assert.ok(path.isAbsolute(patchJson[0].config?.root ?? ""));
      assert.ok(patchJson[0].config?.root?.startsWith(path.resolve(tmpDir)));
      assert.equal(patchJson[1].id, "session-query-sqlite");
      assert.equal(patchJson[1].disabled, true);

      fs.writeFileSync(
        path.join(tmpDir, "cordis.patch.yml"),
        [
          "- id: agent-default-model",
          "  config:",
          "    provider: deepseek-official",
          "    model: deepseek-reasoner",
        ].join("\n"),
        "utf8",
      );
      assert.equal(
        readDshConfiguredModelHint(tmpDir),
        "deepseek-official/deepseek-reasoner",
      );

      const adapter = new DshHarnessAdapter();
      assert.equal(
        adapter.classifyError("no api key for provider route")?.remediation
          ?.loginCommand,
        "dsh web",
      );
      assert.equal(
        adapter.classifyError(
          "mcp-client(mondchat): initial connection or tool synchronization failed",
        )?.code,
        "harness_failed",
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Antigravity brand family folding, placeholder filtering, and error classification", () => {
  it("folds leveled colon/hyphen/paren variants into model families + efforts and reconstructs wire IDs", () => {
    const rawEntries = [
      { value: "MODEL_PLACEHOLDER_M1", name: "Placeholder" },
      { value: "gemini-2.5-pro:low", name: "Gemini 2.5 Pro (Low)" },
      { value: "gemini-2.5-pro:high", name: "Gemini 2.5 Pro (High)" },
      { value: "Gemini Neon (Medium)", name: "Gemini Neon (Medium)" },
      { value: "Gemini Neon (High)", name: "Gemini Neon (High)" },
      { value: "gemini-flash", name: "Gemini Flash" },
    ];

    assert.equal(isAntigravityPlaceholderModel("MODEL_PLACEHOLDER_M1"), true);
    assert.equal(isAntigravityPlaceholderModel("gemini-2.5-pro"), false);

    const collapsed = collapseAntigravityModelFamilies(
      rawEntries,
      "gemini-2.5-pro:high",
    );
    assert.deepEqual(
      collapsed.models.map((m) => m.id),
      ["gemini-2.5-pro", "Gemini Neon", "gemini-flash"],
    );
    assert.equal(collapsed.defaultFamily, "gemini-2.5-pro");
    assert.equal(collapsed.defaultEffort, "high");
    assert.deepEqual(
      collapsed.models[0].efforts?.map((e) => e.value),
      ["low", "high"],
    );
    assert.deepEqual(
      collapsed.models[1].efforts?.map((e) => e.value),
      ["medium", "high"],
    );

    assert.equal(
      resolveAntigravityWireModel("gemini-2.5-pro", "low", rawEntries),
      "gemini-2.5-pro:low",
    );
    assert.equal(
      resolveAntigravityWireModel("Gemini Neon", "medium", rawEntries),
      "Gemini Neon (Medium)",
    );
    // Explicitly verify non-first paren variant resolves to (High) rather than falling back to firstVariant.
    assert.equal(
      resolveAntigravityWireModel("Gemini Neon", "high", rawEntries),
      "Gemini Neon (High)",
    );
    assert.equal(
      resolveAntigravityWireModel("Gemini Neon ", "High", rawEntries),
      "Gemini Neon (High)",
    );
    // Verify Extra high / xhigh paren variant round-trips cleanly.
    const xhighEntries = [
      { value: "Gemini Neon (Medium)", name: "Gemini Neon (Medium)" },
      { value: "Gemini Neon (Extra high)", name: "Gemini Neon (Extra high)" },
    ];
    assert.equal(
      resolveAntigravityWireModel("Gemini Neon", "xhigh", xhighEntries),
      "Gemini Neon (Extra high)",
    );
    assert.equal(
      resolveAntigravityWireModel("Gemini Neon", "Extra high", xhighEntries),
      "Gemini Neon (Extra high)",
    );

    const adapter = new AntigravityHarnessAdapter();
    const authErr = adapter.classifyError(
      "ACP JSON-RPC error (-32000): Authentication required",
    );
    assert.equal(authErr?.code, "harness_auth_required");
    assert.equal(authErr?.remediation?.loginCommand, "agy login");

    const verifyErr = adapter.classifyError(
      "Google account verification required before using this model",
    );
    assert.equal(verifyErr?.code, "harness_auth_required");
    assert.equal(
      verifyErr?.remediation?.summaryKey,
      "harness.antigravity.verification_required",
    );

    assert.equal(
      adapter.classifyError("RESOURCE_EXHAUSTED quota exceeded")?.code,
      "harness_quota_or_rate_limit",
    );
    assert.equal(
      adapter.classifyError("empty model catalog")?.code,
      "harness_model_unavailable",
    );
    assert.equal(
      adapter.classifyError(
        'Model "nonexistent-model" is not offered by this harness',
      )?.code,
      "harness_model_unavailable",
    );
  });

  it("omits --app-data-dir and attaches session thought_level efforts for bare Antigravity models", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-agy-acp-"));
    try {
      const mockAgy = path.join(tmpDir, "mock-agy-acp.mjs");
      fs.writeFileSync(
        mockAgy,
        [
          'import readline from "node:readline";',
          'if (process.argv.includes("--version")) { console.log("1.6.4"); process.exit(0); }',
          'if (process.argv.includes("--app-data-dir")) {',
          '  console.error("must not pass --app-data-dir");',
          "  process.exit(2);",
          "}",
          "const rl = readline.createInterface({ input: process.stdin });",
          'rl.on("line", (line) => {',
          "  const msg = JSON.parse(line);",
          '  if (msg.method === "initialize") {',
          '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentInfo: { name: "Antigravity ACP Server", version: "1.6.4" } } }) + "\\n");',
          '  } else if (msg.method === "session/new") {',
          '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "agy-1", configOptions: [',
          '      { id: "model", category: "model", currentValue: "gemini-4-neon", options: [{ value: "gemini-4-neon", name: "Gemini Neon" }, { value: "claude-opus-5-5", name: "Claude Opus 5.5" }] },',
          '      { id: "thought_level", category: "thought_level", currentValue: "high", options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }, { value: "xhigh", name: "Extra" }] }',
          '    ] } }) + "\\n");',
          "  }",
          "});",
        ].join("\n"),
        "utf8",
      );

      const adapter = new AntigravityHarnessAdapter();
      const profile = {
        id: "antigravity",
        brand: "antigravity" as const,
        builtin: true,
        name: "Antigravity",
        commandOverride: process.execPath,
        argsOverride: [mockAgy],
      };

      const discovered = await adapter.discoverModels(profile);
      assert.equal(discovered.source, "session");
      assert.equal(discovered.warning, undefined);
      assert.equal(discovered.defaultModel, "gemini-4-neon");
      assert.deepEqual(
        discovered.models.map((m) => m.id),
        ["gemini-4-neon", "claude-opus-5-5"],
      );
      assert.deepEqual(
        discovered.models[0].efforts?.map((e) => e.value),
        ["low", "high", "xhigh"],
      );
      assert.equal(discovered.models[0].defaultEffort, "high");

      const tested = await adapter.testConnection(profile);
      assert.equal(tested.ok, true);
      assert.equal(tested.resolvedModel, "gemini-4-neon");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("Codex brand error classification & static probe", () => {
  it("detects custom model_provider in config.toml statically while requiring auth for openai", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "jk-codex-static-"));
    try {
      const adapter = new CodexHarnessAdapter();
      const customHome = path.join(tmpDir, "custom");
      fs.mkdirSync(customHome, { recursive: true });
      fs.writeFileSync(
        path.join(customHome, "config.toml"),
        'model = "opencode-go/deepseek"\nmodel_provider = "magpie"\n[model_providers.magpie]\nbase_url = "http://127.0.0.1:3425/v1"\n',
        "utf8",
      );

      const customProbe = await adapter.probe(
        {
          id: "codex",
          brand: "codex",
          builtin: true,
          name: "Codex",
          commandOverride: process.execPath,
          brandOptions: { codexHome: customHome },
        },
        { env: { HOME: tmpDir, USERPROFILE: tmpDir } },
      );
      assert.equal(customProbe.availability, "unverified");
      assert.equal(customProbe.authStatus, "authenticated");
      assert.match(customProbe.authDetail ?? "", /magpie/);

      const openaiHome = path.join(tmpDir, "openai");
      fs.mkdirSync(openaiHome, { recursive: true });
      fs.writeFileSync(
        path.join(openaiHome, "config.toml"),
        'model = "gpt-5.3-codex"\nmodel_provider = "openai"\n',
        "utf8",
      );
      const openaiProbe = await adapter.probe(
        {
          id: "codex",
          brand: "codex",
          builtin: true,
          name: "Codex",
          commandOverride: process.execPath,
          brandOptions: { codexHome: openaiHome },
        },
        { env: { HOME: tmpDir, USERPROFILE: tmpDir } },
      );
      assert.equal(openaiProbe.availability, "needs_auth");
      assert.equal(openaiProbe.authStatus, "unauthenticated");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("classifies missing CLI, auth required, quota, and unsupported model cleanly", () => {
    const adapter = new CodexHarnessAdapter();
    assert.equal(
      adapter.classifyError("spawn codex ENOENT")?.code,
      "harness_not_installed",
    );
    assert.equal(
      adapter.classifyError("Not signed in; run codex login")?.remediation
        ?.loginCommand,
      "codex login",
    );
    assert.equal(
      adapter.classifyError("usage limit reached (429)")?.code,
      "harness_quota_or_rate_limit",
    );
    assert.equal(
      adapter.classifyError("Codex does not offer model foo")?.code,
      "harness_model_unavailable",
    );
  });
});
