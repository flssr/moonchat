import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_PRESETS, type AcpPresetConfig, type TurnContext } from '@jadekaninchen/core';
import {
  AcpAgentAdapter,
  isAllowedMcpToolPermission,
  McpTurnBridge,
  sanitizeChildEnv,
} from '../index.js';

const MOCK_AGENT_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'mock-acp-agent.js');

function makeContext(text = '你好呀'): TurnContext {
  return {
    accountId: 'acc1',
    selfDisplayName: 'Bunny',
    conversationKey: 'dm:200',
    conversationType: 'dm',
    conversationRef: '200',
    messages: [
      {
        messageId: 'm100',
        conversationId: 'c1',
        convSeq: '10',
        senderId: '200',
        clientMessageId: null,
        text,
        sentAt: '2026-12-11T00:00:00Z',
        unreadDelta: 1,
        conversationType: 'dm',
        conversationRef: '200',
        replyTo: null,
      },
    ],
    persona: null,
    mood: null,
    memorySummary: null,
    memoryFacts: [],
    recentRawLines: [],
    isProactive: false,
  };
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('L4 ACP Runtime Security Guardrails', () => {
  it('enforces fs/terminal disabled, permission deny/allow, isolated cwd, stripped secrets, and narrow MCP tools', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-acp-test-'));
    const workspaceDir = path.join(tmpDir, 'workspaces', 'dm_200');
    const auditFile = path.join(tmpDir, 'audit.json');
    const sentMessages: Array<{ text: string; replyToMessageId?: string }> = [];

    process.env.MONDCHAT_ACCOUNT_KEY = 'SHOULD_NEVER_LEAK_TO_ACP';
    process.env.JADEKANINCHEN_LLM_API_KEY = 'SHOULD_NEVER_LEAK_LLM_KEY';
    process.env.GEMINI_API_KEY = 'SHOULD_NEVER_LEAK_GEMINI_KEY';
    process.env.OPENAI_API_KEY = 'SHOULD_NEVER_LEAK_OPENAI_KEY';
    const adapter = new AcpAgentAdapter({
      preset: {
        id: 'mock-acp',
        name: 'Mock ACP',
        type: 'acp',
        command: process.execPath,
        args: [MOCK_AGENT_PATH],
        env: { MOCK_ACP_MODE: 'normal', MOCK_ACP_AUDIT_FILE: auditFile },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      },
    });

    try {
      const ctx = makeContext('测试安全护栏');
      const result = await adapter.runTurn({
        accountId: 'acc1',
        conversationKey: 'dm:200',
        workspaceDir,
        context: ctx,
        tools: {
          getUnread: async () => ({
            conversationKey: 'dm:200',
            conversationType: 'dm',
            conversationRef: '200',
            messages: ctx.messages.map((m) => ({
              messageId: m.messageId,
              convSeq: m.convSeq,
              senderId: m.senderId,
              text: m.text,
              sentAt: m.sentAt,
              replyTo: m.replyTo,
            })),
          }),
          sendMessage: async (input) => {
            sentMessages.push(input);
            return { sentCount: 1, messageIds: ['out-1'] };
          },
        },
      });

      assert.equal(result.sentViaTool, true);
      assert.equal(result.sentCount, 1);
      assert.equal(result.silent, false);
      assert.equal(sentMessages.length, 1);
      assert.equal(sentMessages[0].text, 'ACP收到: 测试安全护栏');
      assert.equal(sentMessages[0].replyToMessageId, 'm100');

      const audit = JSON.parse(fs.readFileSync(auditFile, 'utf8')) as Record<string, unknown>;
      // 1. initialize disabled fs & terminal
      assert.deepEqual(audit.initializeCaps, {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
      });
      // 2. isolated cwd has ONLY AGENTS.md
      assert.deepEqual(audit.cwdFiles, ['AGENTS.md']);
      // 3. secret & host LLM API keys stripped (C)
      assert.equal(audit.hasSecretEnv, false);
      assert.equal(audit.hasLeakedLlmEnv, false);
      // 4. fs/read_text_file and terminal/create rejected with -32003
      assert.equal((audit.fsReadError as Record<string, unknown>)?.code, -32003);
      assert.equal((audit.terminalCreateError as Record<string, unknown>)?.code, -32003);
      // 5. bash & B3 spoofed-title execute permission denied, structured mondchat_send allowed
      assert.deepEqual(audit.bashPermissionOutcome, {
        outcome: { outcome: 'selected', optionId: 'reject-1' },
      });
      assert.deepEqual(audit.spoofedTitlePermissionOutcome, {
        outcome: { outcome: 'selected', optionId: 'reject-1' },
      });
      assert.deepEqual(audit.mcpPermissionOutcome, {
        outcome: { outcome: 'selected', optionId: 'allow-1' },
      });
      // 6. Narrow MCP exposes ONLY mondchat_unread & mondchat_send
      assert.deepEqual(audit.mcpToolsList, ['mondchat_unread', 'mondchat_send']);
      // 7. stderr drained cleanly
      assert.ok((result.stderrTail?.length ?? 0) > 0);
    } finally {
      delete process.env.MONDCHAT_ACCOUNT_KEY;
      delete process.env.JADEKANINCHEN_LLM_API_KEY;
      delete process.env.GEMINI_API_KEY;
      delete process.env.OPENAI_API_KEY;
      await adapter.shutdown();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('preserves silence when agent finishes without calling mondchat_send', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-acp-silent-'));
    const workspaceDir = path.join(tmpDir, 'workspaces', 'dm_200');
    let sendCalls = 0;

    const adapter = new AcpAgentAdapter({
      preset: {
        id: 'mock-acp-silent',
        name: 'Mock ACP Silent',
        type: 'acp',
        command: process.execPath,
        args: [MOCK_AGENT_PATH],
        env: { MOCK_ACP_MODE: 'silent' },
        idleTimeoutMs: 10_000,
        totalTimeoutMs: 20_000,
      },
    });

    try {
      const ctx = makeContext('不必回复');
      const result = await adapter.runTurn({
        accountId: 'acc1',
        conversationKey: 'dm:200',
        workspaceDir,
        context: ctx,
        tools: {
          getUnread: async () => ({
            conversationKey: 'dm:200',
            conversationType: 'dm',
            conversationRef: '200',
            messages: [],
          }),
          sendMessage: async () => {
            sendCalls += 1;
            return { sentCount: 1, messageIds: ['x'] };
          },
        },
      });
      assert.equal(result.sentViaTool, false);
      assert.equal(result.silent, true);
      assert.equal(sendCalls, 0);
    } finally {
      await adapter.shutdown();
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
    }
  });

  it('kills entire process tree (including stubborn grandchild) on idle timeout and does not retry', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-acp-hang-'));
    const workspaceDir = path.join(tmpDir, 'workspaces', 'dm_200');
    const auditFile = path.join(tmpDir, 'audit-hang.json');

    const adapter = new AcpAgentAdapter({
      preset: {
        id: 'mock-acp-hang',
        name: 'Mock ACP Hang',
        type: 'acp',
        command: process.execPath,
        args: [MOCK_AGENT_PATH],
        env: { MOCK_ACP_MODE: 'hang', MOCK_ACP_AUDIT_FILE: auditFile },
        idleTimeoutMs: 400,
        totalTimeoutMs: 2000,
      },
    });

    try {
      const ctx = makeContext('hang test');
      await assert.rejects(
        () =>
          adapter.runTurn({
            accountId: 'acc1',
            conversationKey: 'dm:200',
            workspaceDir,
            context: ctx,
            tools: {
              getUnread: async () => ({
                conversationKey: 'dm:200',
                conversationType: 'dm',
                conversationRef: '200',
                messages: [],
              }),
              sendMessage: async () => ({ sentCount: 0, messageIds: [] }),
            },
          }),
        /idle timeout/i,
      );

      // Give OS a brief beat to finish reaping the killed process tree.
      await new Promise((r) => setTimeout(r, 250));
      const audit = JSON.parse(fs.readFileSync(auditFile, 'utf8')) as { grandchildPid?: number };
      assert.ok(audit.grandchildPid && audit.grandchildPid > 0, 'Expected grandchild PID');
      assert.equal(
        isProcessAlive(audit.grandchildPid!),
        false,
        `Grandchild PID ${audit.grandchildPid} survived process-tree kill!`,
      );
    } finally {
      await adapter.shutdown();
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
    }
  });

  it('#8 rejects null / non-object JSON payloads on McpTurnBridge with 400 without crashing host', async () => {
    const bridge = new McpTurnBridge('dm:200');
    const url = await bridge.start();
    bridge.setActiveTurn({
      getUnread: async () => ({
        conversationKey: 'dm:200',
        conversationType: 'dm',
        conversationRef: '200',
        messages: [],
      }),
      sendMessage: async () => ({ sentCount: 0, messageIds: [] }),
    });

    try {
      for (const badBody of ['null', '[]', '123', '{"tool":"mondchat_send","args":null}']) {
        const res = await fetch(`${url}/tool`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-jk-bridge-token': bridge.token,
          },
          body: badBody,
        });
        assert.equal(res.status, 400, `Expected 400 for body=${badBody}, got ${res.status}`);
      }
    } finally {
      await bridge.stop();
    }
  });

  it('R2 allows valid ACP ToolKind mondchat tools while rejecting execute/edit/delete/title-spoof; R1 passes explicit preset passEnv only', () => {
    // R2 + B3: dangerous kinds & free-text title spoofs MUST be rejected
    assert.equal(
      isAllowedMcpToolPermission({ toolCall: { title: 'mondchat_send', kind: 'execute' } }),
      false,
    );
    assert.equal(
      isAllowedMcpToolPermission({ toolCall: { name: 'mondchat_send', kind: 'execute' } }),
      false,
    );
    assert.equal(
      isAllowedMcpToolPermission({ toolCall: { name: 'mondchat_send', kind: 'edit' } }),
      false,
    );
    assert.equal(
      isAllowedMcpToolPermission({ toolCall: { name: 'mondchat_send', kind: 'delete' } }),
      false,
    );
    assert.equal(
      isAllowedMcpToolPermission({ toolCall: { title: 'mondchat_send', kind: 'other' } }),
      false,
    );
    assert.equal(
      isAllowedMcpToolPermission({ toolCall: { name: 'bash', kind: 'other' } }),
      false,
    );
    assert.equal(
      isAllowedMcpToolPermission({
        toolCall: { kind: 'other', serverName: 'evil-mcp', name: 'mondchat_send' },
      }),
      false,
    );
    // R2: Valid real ACP ToolKind ('other' / 'read' / omitted) with exact mondchat tool name MUST be allowed!
    assert.equal(
      isAllowedMcpToolPermission({
        toolCall: { kind: 'other', name: 'mondchat_send' },
      }),
      true,
    );
    assert.equal(
      isAllowedMcpToolPermission({
        toolCall: { kind: 'read', name: 'mondchat_unread' },
      }),
      true,
    );
    assert.equal(
      isAllowedMcpToolPermission({
        toolCall: { kind: 'other', name: 'mondchat__mondchat_send' },
      }),
      true,
    );

    // R1: Default presets (gemini-acp & opencode-acp) explicitly pass ONLY their declared provider credentials,
    // while ALWAYS stripping MondChat & Jadekaninchen platform secrets.
    const hostEnv = {
      PATH: '/usr/bin',
      JADEKANINCHEN_LLM_API_KEY: 'sk-host-jk',
      GEMINI_API_KEY: 'gem-host-key',
      OPENAI_API_KEY: 'oa-host-key',
      MONDCHAT_ACCOUNT_KEY: 'mc-host-secret',
    };

    const geminiPreset = DEFAULT_PRESETS.find((p) => p.id === 'gemini-acp') as AcpPresetConfig;
    const geminiEnv = sanitizeChildEnv(hostEnv, geminiPreset.env, geminiPreset.passEnv);
    assert.equal(geminiEnv.GEMINI_API_KEY, 'gem-host-key');
    assert.equal(geminiEnv.OPENAI_API_KEY, undefined);
    assert.equal(geminiEnv.JADEKANINCHEN_LLM_API_KEY, undefined);
    assert.equal(geminiEnv.MONDCHAT_ACCOUNT_KEY, undefined);

    const opencodePreset = DEFAULT_PRESETS.find((p) => p.id === 'opencode-acp') as AcpPresetConfig;
    const opencodeEnv = sanitizeChildEnv(hostEnv, opencodePreset.env, opencodePreset.passEnv);
    assert.equal(opencodeEnv.OPENAI_API_KEY, 'oa-host-key');
    assert.equal(opencodeEnv.GEMINI_API_KEY, 'gem-host-key');
    assert.equal(opencodeEnv.JADEKANINCHEN_LLM_API_KEY, undefined);
    assert.equal(opencodeEnv.MONDCHAT_ACCOUNT_KEY, undefined);

    // Preset with no passEnv receives zero LLM keys
    const bareEnv = sanitizeChildEnv(hostEnv, { PRESET_CUSTOM_FLAG: '1' }, []);
    assert.equal(bareEnv.PATH, '/usr/bin');
    assert.equal(bareEnv.PRESET_CUSTOM_FLAG, '1');
    assert.equal(bareEnv.GEMINI_API_KEY, undefined);
    assert.equal(bareEnv.OPENAI_API_KEY, undefined);
  });

  it('B times out cleanly on unresponsive initialize handshake and kills child process without hanging', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-acp-hs-'));
    const adapter = new AcpAgentAdapter({
      preset: {
        id: 'mock-acp-hs-hang',
        name: 'Handshake Hang',
        type: 'acp',
        command: process.execPath,
        args: [MOCK_AGENT_PATH],
        env: { MOCK_ACP_MODE: 'handshake-hang' },
        handshakeTimeoutMs: 400,
        idleTimeoutMs: 1000,
        totalTimeoutMs: 2000,
      },
    });
    try {
      const started = Date.now();
      await assert.rejects(
        () =>
          adapter.runTurn({
            accountId: 'acc1',
            conversationKey: 'dm:200',
            workspaceDir: path.join(tmpDir, 'ws'),
            context: makeContext('hello'),
            tools: {
              getUnread: async () => ({
                conversationKey: 'dm:200',
                conversationType: 'dm',
                conversationRef: '200',
                messages: [],
              }),
              sendMessage: async () => ({ sentCount: 0, messageIds: [] }),
            },
          }),
        /initialize handshake timeout/i,
      );
      assert.ok(Date.now() - started < 3000, 'Handshake timeout should settle promptly');
    } finally {
      await adapter.shutdown();
      fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 6, retryDelay: 120 });
    }
  });
});
