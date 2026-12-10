import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { WebSocketServer } from 'ws';
import {
  BizRestClient,
  DispatchWsClient,
  loadWsCodec,
  SyncEngine,
  type ChatMessage,
  type ConversationState,
  type SyncState,
  type TypingEvent,
} from '../index.js';

describe('L1 Transport: ws.proto codec', () => {
  it('loads real backend/mondchat-common ws.proto and round-trips frames including reply_to & typing', () => {
    const codec = loadWsCodec();
    assert.ok(
      codec.protoPath.replace(/\\/g, '/').endsWith('backend/mondchat-common/src/main/proto/ws.proto'),
      `Expected real repo ws.proto, got ${codec.protoPath}`,
    );

    const authBytes = codec.encodeClientFrame({ authenticate: { jwt: 'jwt-123' } });
    const decodedAuth = codec.decodeClientFrame(authBytes);
    assert.deepEqual(decodedAuth.authenticate, { jwt: 'jwt-123' });

    const typingBytes = codec.encodeClientFrame({ typing: { peerAccountId: '100000002' } });
    const decodedTyping = codec.decodeClientFrame(typingBytes);
    assert.deepEqual(decodedTyping.typing, { peerAccountId: '100000002' });

    const msgBytes = codec.encodeServerFrame({
      messageCreated: {
        messageId: '9001',
        conversationId: '501',
        convSeq: '12',
        senderId: '100000002',
        text: 'hello with quote',
        createdAt: '2026-12-11T00:00:00Z',
        unreadDelta: 1,
        conversationType: 'dm',
        conversationRef: '100000002',
        replyTo: {
          messageId: '8999',
          senderId: '100000001',
          text: 'original message',
        },
      },
    });
    const decodedMsg = codec.decodeServerFrame(msgBytes);
    const mc = decodedMsg.messageCreated as Record<string, unknown>;
    assert.equal(mc.messageId, '9001');
    assert.deepEqual(mc.replyTo, {
      messageId: '8999',
      senderId: '100000001',
      text: 'original message',
    });
  });
});

describe('L1 Transport: SyncEngine state machine', () => {
  it('transitions READY -> SYNCING -> LIVE, repairs gaps via after_seq, drains buffer, and persists sync-cursors.json', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-sync-'));
    const cursorsFile = path.join(tmpDir, 'sync-cursors.json');

    try {
      const states: SyncState[] = [];
      const delivered: ChatMessage[] = [];
      const typingEvents: TypingEvent[] = [];

      let snapshotDelayResolve: (() => void) | null = null;
      const snapshotGate = new Promise<void>((r) => {
        snapshotDelayResolve = r;
      });

      const historyCalls: Array<{ type: string; ref: string; afterSeq?: string }> = [];

      const engine = new SyncEngine({
        cursorsFile,
        periodicSnapshotMs: 0,
        dataSource: {
          async getUnreadSnapshot(): Promise<ConversationState[]> {
            await snapshotGate;
            return [
              {
                conversationId: 'c1',
                conversationType: 'dm',
                conversationRef: '200',
                readSeq: '0',
                latestSeq: '3',
                unreadCount: 3,
                latestMessage: null,
              },
            ];
          },
          async getHistory(type, ref, query): Promise<ChatMessage[]> {
            historyCalls.push({ type, ref, afterSeq: query?.afterSeq });
            const after = Number(query?.afterSeq ?? '0');
            const all: ChatMessage[] = [1, 2, 3].map((seq) => ({
              messageId: `m${seq}`,
              conversationId: 'c1',
              convSeq: String(seq),
              senderId: '200',
              clientMessageId: null,
              text: `msg-${seq}`,
              sentAt: `2026-12-11T00:00:0${seq}Z`,
              unreadDelta: 1,
              conversationType: 'dm',
              conversationRef: '200',
              replyTo: null,
            }));
            return all.filter((m) => Number(m.convSeq) > after);
          },
        },
        onStateChange: (s) => states.push(s),
        onMessage: (m) => delivered.push(m),
        onTyping: (t) => typingEvents.push(t),
      });

      engine.setConnecting();
      const syncPromise = engine.handleReady();
      assert.equal(engine.state, 'SYNCING');

      // Typing bypasses SYNC buffer immediately.
      engine.handleTyping({ senderId: '200', sentAt: '2026-12-11T00:00:05Z', expiresInMs: 5000 });
      assert.equal(typingEvents.length, 1);

      // Buffer seq 4 while SYNCING (snapshot covers 1..3).
      engine.handleMessageCreated({
        messageId: 'm4',
        conversationId: 'c1',
        convSeq: '4',
        senderId: '200',
        clientMessageId: null,
        text: 'msg-4-buffered',
        sentAt: '2026-12-11T00:00:04Z',
        unreadDelta: 1,
        conversationType: 'dm',
        conversationRef: '200',
        replyTo: null,
      });

      snapshotDelayResolve!();
      await syncPromise;

      assert.deepEqual(states, ['CONNECTING', 'READY', 'SYNCING', 'LIVE']);
      assert.equal(historyCalls.length, 1);
      assert.equal(historyCalls[0].afterSeq, '0');
      assert.deepEqual(
        delivered.map((m) => m.convSeq),
        ['1', '2', '3', '4'],
      );

      // Verify sync-cursors.json persisted on disk.
      const saved = JSON.parse(fs.readFileSync(cursorsFile, 'utf8')) as Record<string, { lastAppliedSeq: string }>;
      assert.equal(saved['dm:200'].lastAppliedSeq, '4');

      // Duplicate seq <= 4 should be ignored in LIVE.
      engine.handleMessageCreated({
        messageId: 'm4',
        conversationId: 'c1',
        convSeq: '4',
        senderId: '200',
        clientMessageId: null,
        text: 'msg-4-dup',
        sentAt: '2026-12-11T00:00:04Z',
        unreadDelta: 1,
        conversationType: 'dm',
        conversationRef: '200',
        replyTo: null,
      });
      assert.equal(delivered.length, 4);

      // Stale typing older than msg-4 should be dropped.
      engine.handleTyping({ senderId: '200', sentAt: '2026-12-11T00:00:03Z', expiresInMs: 5000 });
      assert.equal(typingEvents.length, 1);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('repairs live gap (conv_seq > latest_seq + 1) and tags long-disconnect backlog', async () => {
    let currentTime = 1_000_000;
    const delivered: ChatMessage[] = [];
    let snapshotLatest = '1';
    const storeMsgs: ChatMessage[] = [
      {
        messageId: 'm1',
        conversationId: 'c1',
        convSeq: '1',
        senderId: '200',
        clientMessageId: null,
        text: 'one',
        sentAt: '2026-12-11T00:00:01Z',
        unreadDelta: 1,
        conversationType: 'dm',
        conversationRef: '200',
        replyTo: null,
      },
    ];

    const engine = new SyncEngine({
      periodicSnapshotMs: 0,
      backlogThresholdMs: 30 * 60 * 1000,
      now: () => currentTime,
      dataSource: {
        async getUnreadSnapshot() {
          return [
            {
              conversationId: 'c1',
              conversationType: 'dm',
              conversationRef: '200',
              readSeq: '0',
              latestSeq: snapshotLatest,
              unreadCount: Number(snapshotLatest),
              latestMessage: null,
            },
          ];
        },
        async getHistory(_type, _ref, query) {
          const after = Number(query?.afterSeq ?? '0');
          return storeMsgs.filter((m) => Number(m.convSeq) > after);
        },
      },
      onMessage: (m) => delivered.push(m),
    });

    await engine.handleReady();
    assert.equal(engine.state, 'LIVE');
    assert.deepEqual(delivered.map((m) => m.convSeq), ['1']);

    // Simulate disconnect for 40 minutes (> 30m threshold), during which seq 2 & 3 arrived.
    engine.handleDisconnected('net-drop');
    currentTime += 40 * 60 * 1000;
    storeMsgs.push(
      { ...storeMsgs[0], messageId: 'm2', convSeq: '2', text: 'two' },
      { ...storeMsgs[0], messageId: 'm3', convSeq: '3', text: 'three' },
    );
    snapshotLatest = '3';

    await engine.handleReady();
    assert.equal(engine.state, 'LIVE');
    assert.deepEqual(delivered.map((m) => `${m.convSeq}:${Boolean(m.isBacklog)}`), [
      '1:false',
      '2:true',
      '3:true',
    ]);
  });

  it('triggers overflow callback when SYNC buffer exceeds maxBufferSize', async () => {
    let overflowed = false;
    let releaseSnapshot: () => void = () => {};
    const snapshotWaiter = new Promise<void>((r) => {
      releaseSnapshot = r;
    });
    const engine = new SyncEngine({
      maxBufferSize: 2,
      periodicSnapshotMs: 0,
      dataSource: {
        async getUnreadSnapshot() {
          await snapshotWaiter;
          return [];
        },
        async getHistory() {
          return [];
        },
      },
      onBufferOverflow: () => {
        overflowed = true;
      },
    });

    const p = engine.handleReady();
    for (let i = 1; i <= 3; i += 1) {
      engine.handleMessageCreated({
        messageId: `m${i}`,
        conversationId: 'c1',
        convSeq: String(i),
        senderId: '200',
        clientMessageId: null,
        text: `t${i}`,
        sentAt: new Date().toISOString(),
        unreadDelta: 1,
        conversationType: 'dm',
        conversationRef: '200',
        replyTo: null,
      });
    }
    assert.equal(overflowed, true);
    engine.handleDisconnected('overflow');
    releaseSnapshot();
    await p;
  });
});

describe('L1 Transport: BizRestClient & DispatchWsClient', () => {
  it('honors 429 Retry-After, never retries 500 sendMessage, and omits leaveGroup', async () => {
    const sleeps: number[] = [];
    const rateLimits: number[] = [];
    let sendAttempts = 0;
    let mode: '429-then-ok' | '500' = '429-then-ok';

    const biz = new BizRestClient({
      apiBase: 'http://mock.local',
      accountKey: 'secret-key',
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      onRateLimited: (ms) => rateLimits.push(ms),
      fetchImpl: (async (url: string | URL) => {
        const s = String(url);
        if (s.endsWith('/api/sessions')) {
          return new Response(
            JSON.stringify({
              account_id: 100000001,
              display_name: 'Bunny',
              type: 'agent',
              login_token: 'tok',
              dispatch: { gateway_url: 'ws://127.0.0.1:9999/im', credential: 'tok' },
              expires_at: new Date(Date.now() + 3600_000).toISOString(),
            }),
            { status: 200 },
          );
        }
        sendAttempts += 1;
        if (mode === '429-then-ok' && sendAttempts === 1) {
          return new Response(JSON.stringify({ code: 'rate_limited', message: 'slow down' }), {
            status: 429,
            headers: { 'retry-after': '2' },
          });
        }
        if (mode === '500') {
          return new Response(JSON.stringify({ code: 'internal_error', message: 'boom' }), {
            status: 500,
          });
        }
        return new Response(
          JSON.stringify({
            message_id: '777',
            conversation_id: 'c1',
            conv_seq: '5',
            sender_id: '100000001',
            text: 'hi',
            sent_at: '2026-12-11T00:00:00Z',
            conversation_type: 'dm',
            conversation_ref: '100000002',
          }),
          { status: 201 },
        );
      }) as typeof fetch,
    });

    // Explicitly verify leaveGroup is NOT exposed.
    assert.equal('leaveGroup' in biz, false);

    const session = await biz.openSession();
    assert.equal(session.accountId, '100000001');

    const sent = await biz.sendMessage('dm', '100000002', { text: 'hi' });
    assert.equal(sent.messageId, '777');
    assert.deepEqual(sleeps, [2000]);
    assert.deepEqual(rateLimits, [2000]);

    // 500 MUST NOT retry sendMessage.
    mode = '500';
    sendAttempts = 0;
    await assert.rejects(() => biz.sendMessage('dm', '100000002', { text: 'no-retry' }), /HTTP 500/);
    assert.equal(sendAttempts, 1);
  });

  it('throttles DM TypingSignal to <= 1 frame/sec with coalescing', async () => {
    const codec = loadWsCodec();
    const receivedTyping: string[] = [];

    const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 });
    await new Promise<void>((r) => wss.once('listening', r));
    const port = (wss.address() as { port: number }).port;

    wss.on('connection', (ws) => {
      ws.on('message', (raw) => {
        const frame = codec.decodeClientFrame(Buffer.from(raw as Buffer));
        if (frame.authenticate) {
          ws.send(
            codec.encodeServerFrame({
              ready: { connectionId: 'conn-1', heartbeatIntervalMs: 10_000 },
            }),
          );
        } else if (frame.typing) {
          receivedTyping.push(String((frame.typing as Record<string, unknown>).peerAccountId));
        }
      });
    });

    const client = new DispatchWsClient({
      gatewayUrl: `ws://127.0.0.1:${port}/im`,
      credential: 'jwt-1',
      selfAccountId: '100000001',
      typingThrottleMs: 1000,
    });

    try {
      await client.start();
      // Rapid burst of 5 typing signals within 10ms -> only 1 sent immediately, 1 coalesced after 1s.
      for (let i = 0; i < 5; i += 1) {
        client.sendTyping('100000002');
      }
      // Typing to self should be rejected.
      assert.equal(client.sendTyping('100000001'), false);

      await new Promise((r) => setTimeout(r, 150));
      assert.equal(receivedTyping.length, 1);
      assert.equal(receivedTyping[0], '100000002');
    } finally {
      client.stop();
      await new Promise<void>((r) => wss.close(() => r()));
    }
  });
});
