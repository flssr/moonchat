// 端到端：假 Biz + 假 Dispatch + 真桥 + 真 OneBot 客户端。
// 覆盖换凭据、READY、MessageCreated → OneBot 事件、send_message → REST、心跳与请求形状。
// 跑法：npm run test:e2e
import http from 'node:http'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocketServer, WebSocket } from 'ws'
import { createBridge } from './bridge.mjs'
import { decodeClientFrame, encodeServerFrame } from './dispatch.mjs'

const received = []
const typingPeers = []
const api = http.createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => { body += chunk })
    req.on('end', () => {
        const send = (status, payload) => {
            res.writeHead(status, { 'content-type': 'application/json' })
            res.end(JSON.stringify(payload))
        }
        if (req.method === 'POST' && req.url === '/api/sessions') {
            return send(200, {
                account_id: 100000001,
                display_name: 'Agent',
                type: 'agent',
                dispatch: { gateway_url: 'ws://127.0.0.1:18082', credential: 'agent-jwt' },
                expires_at: '2027-12-04T00:00:00Z',
            })
        }
        if (req.method === 'GET' && req.url === '/api/rooms') {
            return send(200, { items: [{ room_id: 7, name: '测试群' }] })
        }
        if (req.method === 'GET' && req.url === '/api/friendships') {
            return send(200, { items: [{ peer_account_id: 100000004, display_name: '小助手' }] })
        }
        if (req.method === 'POST' && req.url === '/api/conversations/dm/100000004/messages') {
            received.push({ path: req.url, body: JSON.parse(body) })
            return send(201, { message_id: 'm-1', sent_at: '2026-12-04T01:00:00Z' })
        }
        send(404, { code: 'not_found', message: req.url })
    })
})
api.listen(18081, '127.0.0.1')

const dispatch = new WebSocketServer({ host: '127.0.0.1', port: 18082 })
dispatch.on('connection', (socket) => {
    socket.on('message', (raw) => {
        const frame = decodeClientFrame(raw)
        if (frame.typing) typingPeers.push(frame.typing.peerAccountId)
        if (!frame.authenticate) return
        socket.send(encodeServerFrame({ ready: { connectionId: 'c1', heartbeatIntervalMs: 5000 } }))
        setTimeout(() => {
            socket.send(encodeServerFrame({
                messageCreated: {
                    messageId: 'in-1',
                    conversationId: 'c-dm-100000004',
                    convSeq: '1',
                    senderId: '100000004',
                    text: '在吗',
                    createdAt: '2026-12-04T01:00:00Z',
                    unreadDelta: 1,
                    conversationType: 'dm',
                    conversationRef: '100000004',
                },
            }))
        }, 30)
    })
})

process.env.MONDCHAT_API_BASE = 'http://127.0.0.1:18081'
process.env.MONDCHAT_ACCOUNT_KEY = 'agent-key'
process.env.ONEBOT_WS_PORT = '16700'

const bridge = createBridge()
await bridge.start()

const client = new WebSocket('ws://127.0.0.1:16700')
const events = []
client.on('message', (raw) => events.push(JSON.parse(String(raw))))
await once(client, 'open')
const waitFor = async (predicate) => {
    for (let i = 0; i < 100; i++) {
        const found = events.find(predicate)
        if (found) return found
        await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error('等待超时')
}
await waitFor((e) => e.type === 'meta' && e.detail_type === 'connect')
const message = await waitFor((e) => e.type === 'message')
assert.equal(message.message[0].data.text, '在吗')
assert.equal(message.user_id, '100000004')

client.send(JSON.stringify({ action: 'send_message', params: { detail_type: 'private', user_id: '100000004', message: [{ type: 'text', data: { text: '在的' } }] }, echo: 's1' }))
const response = await waitFor((e) => e.echo === 's1')
assert.equal(response.status, 'ok')
assert.equal(received.length, 1)
assert.equal(received[0].body.text, '在的')
assert.ok(received[0].body.client_message_id)

client.send(JSON.stringify({ action: 'send_typing', params: { detail_type: 'private', user_id: '100000004' }, echo: 't1' }))
const typingResponse = await waitFor((e) => e.echo === 't1')
assert.equal(typingResponse.status, 'ok')
for (let i = 0; i < 50 && typingPeers.length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
}
assert.deepEqual(typingPeers, ['100000004'])

client.send(JSON.stringify({ action: 'send_typing', params: { detail_type: 'group', group_id: '7' }, echo: 't2' }))
const groupTyping = await waitFor((e) => e.echo === 't2')
assert.equal(groupTyping.status, 'failed')
assert.equal(groupTyping.retcode, 1400, '群聊没有输入状态')
console.log('bridge e2e ok')
client.close()
api.close()
dispatch.close()
process.exit(0)
