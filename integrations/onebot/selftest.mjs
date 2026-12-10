// 桥里有分支的那几块：Dispatch 帧、连接、切段、REST 发送、事件形状、鉴权。
// 跑法：node selftest.mjs（不需要外网，也不需要真后端）
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { WebSocketServer } from 'ws'
import {
    createDispatchConnection,
    decodeClientFrame,
    decodeServerFrame,
    encodeClientFrame,
    encodeServerFrame,
    toWsUrl,
} from './dispatch.mjs'
import {
    buildEvent,
    buildRoomMaps,
    failureView,
    isAuthorized,
    metaConnectEvent,
    metaHeartbeatEvent,
    removeRoom,
    segmentsToText,
    sendText,
    splitText,
} from './protocol.mjs'

// 500 是后端 send request 的上限：超了要切，且不能切出空段或劈开代理对
assert.deepEqual(splitText('a'.repeat(1001)).map((s) => s.length), [500, 500, 1])
assert.deepEqual(splitText('   '), [], '全空白不产出消息')
const emoji = '🐟'.repeat(600)
const emojiParts = splitText(emoji)
assert.equal(emojiParts.length, 3)
assert.equal(emojiParts.join(''), emoji, '拼回去必须一字不差')
assert.equal(emojiParts.every((p) => Array.from(p).every((c) => c === '🐟')), true)

// 群映射只用业务 room_id 展示群名；退群删掉标题
const roomMaps = buildRoomMaps([
    { room_id: 7, name: '测试群' },
    { room_id: 8, name: '另一个群' },
])
assert.equal(roomMaps.roomTitleById.get('7'), '测试群')
removeRoom(roomMaps, 7)
assert.equal(roomMaps.roomTitleById.has('7'), false)

// 帧编解码：认证与 READY 往返，长度前缀正确
const authFrame = encodeClientFrame({ authenticate: { jwt: 'jwt-1' } })
const decodedAuth = decodeClientFrame(authFrame)
assert.equal(decodedAuth.authenticate.jwt, 'jwt-1')
assert.equal(authFrame[0], authFrame.length - 1, '单字节长度前缀')

const readyFrame = encodeServerFrame({ ready: { connectionId: 'c1', heartbeatIntervalMs: 10000 } })
const decodedReady = decodeServerFrame(readyFrame)
assert.equal(decodedReady.ready.connectionId, 'c1')
assert.equal(decodedReady.ready.heartbeatIntervalMs, 10000)

// Dispatch 连接：认证、READY、心跳 ACK、MessageCreated 回调
const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
await once(wss, 'listening')
const { port } = wss.address()
let seenJwt = null
let heartbeats = 0
let serverSocketClosed = false
const typings = []
wss.on('connection', (socket) => {
    socket.on('close', () => { serverSocketClosed = true })
    socket.on('message', (raw) => {
        const frame = decodeClientFrame(raw)
        if (frame.authenticate) {
            seenJwt = frame.authenticate.jwt
            socket.send(encodeServerFrame({ ready: { connectionId: 'conn-1', heartbeatIntervalMs: 1000 } }))
            socket.send(encodeServerFrame({
                messageCreated: {
                    messageId: '9001',
                    conversationId: 'c-action',
                    convSeq: '3',
                    senderId: '100000004',
                    text: '你好',
                    createdAt: '2026-12-04T01:00:00Z',
                    unreadDelta: 1,
                    conversationType: 'dm',
                    conversationRef: '100000004',
                },
            }))
        } else if (frame.heartbeat) {
            heartbeats += 1
            socket.send(encodeServerFrame({ heartbeatAck: {} }))
        } else if (frame.typing) {
            typings.push(frame.typing.peerAccountId)
        }
    })
})

const received = []
let readyInfo = null
let closeNotified = 0
const connection = createDispatchConnection({
    gatewayUrl: `ws://127.0.0.1:${port}`,
    credential: 'jwt-test',
    onMessage: (message) => received.push(message),
    onReady: (info) => { readyInfo = info },
    onClose: () => { closeNotified += 1 },
})
await connection.start()
assert.equal(seenJwt, 'jwt-test')
assert.equal(readyInfo.heartbeatIntervalMs, 1000)
assert.equal(received.length, 1)
assert.equal(received[0].messageId, '9001')
assert.equal(received[0].conversationType, 'dm')
assert.equal(received[0].conversationRef, '100000004')
assert.equal(received[0].unreadDelta, 1)
assert.equal(typeof received[0].senderId, 'string')
await new Promise((resolve) => setTimeout(resolve, 1150))
assert.ok(heartbeats >= 1, 'READY 后按间隔发心跳')
assert.equal(connection.sendTyping('43'), true)
for (let i = 0; i < 50 && typings.length === 0; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10))
}
assert.deepEqual(typings, ['43'], '输入状态带对端账号 id')
connection.stop()
assert.equal(connection.sendTyping('43'), false, '停止后不再发输入状态')
for (let i = 0; i < 50 && !serverSocketClosed; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20))
}
assert.equal(serverSocketClosed, true, 'stop() 必须关闭底层 socket')
assert.equal(closeNotified, 0, '显式 stop 不应触发 onClose')
wss.close()

// REST 发送切段：每段各自一块，最后一条响应作为结果
const chunks = []
const sent = await sendText(async (chunk) => {
    chunks.push(chunk)
    return { messageId: `m-${chunks.length}`, sentAt: '2026-12-04T01:00:00Z' }
}, { text: 'a'.repeat(1001) })
assert.deepEqual(chunks.map((c) => c.length), [500, 500, 1])
assert.equal(sent.message_id, 'm-3')
assert.equal(sent.time, Date.parse('2026-12-04T01:00:00Z') / 1000)

// Biz 字符串错误码不能把 retcode 弄成 NaN；带 retcode 的预检错误保留原码
assert.deepEqual(failureView({ code: 'not_friend', message: '只有好友' }), { retcode: 1500, message: '只有好友' })
assert.deepEqual(failureView(Object.assign(new Error('只支持 text'), { retcode: 1400 })), {
    retcode: 1400,
    message: '只支持 text',
})
assert.deepEqual(failureView(new Error('unknown')), { retcode: 1500, message: 'unknown' })

// 网关地址三种写法都归一成 ws(s)://
assert.equal(toWsUrl('wss://api.mondchat.com/im'), 'wss://api.mondchat.com/im')
assert.equal(toWsUrl('https://api.mondchat.com/im'), 'wss://api.mondchat.com/im')
assert.equal(toWsUrl('localhost:10510'), 'ws://localhost:10510')

// 只收 text 段；其他段必须显式报错，不能静默丢
assert.deepEqual(segmentsToText([{ type: 'text', data: { text: '你好' } }]), { text: '你好', unsupported: null })
assert.equal(segmentsToText([{ type: 'image', data: { file_id: 'x' } }]).unsupported, 'image')

// 事件形状：id 是字符串、群消息用业务 room_id、时间戳是秒
const groupEvent = buildEvent({
    selfId: 100000001,
    roomId: 7,
    message: {
        messageId: '1800000000000000001',
        senderId: '100000002',
        text: 'hi',
        sentAt: '2026-11-21T12:00:00Z',
    },
})
assert.equal(groupEvent.detail_type, 'group')
assert.equal(groupEvent.group_id, '7')
assert.equal(groupEvent.message_id, '1800000000000000001')
assert.equal(groupEvent.user_id, '100000002')
assert.equal(groupEvent.time, Date.parse('2026-11-21T12:00:00Z') / 1000)

const privateEvent = buildEvent({
    selfId: 1,
    roomId: null,
    message: { messageId: '2', senderId: '3', text: 'yo' },
})
assert.equal(privateEvent.detail_type, 'private')
assert.ok(!('group_id' in privateEvent))

// 元事件
const connect = metaConnectEvent({ selfId: 1, impl: 'mondchat-onebot', version: '0.2.0' })
assert.deepEqual(connect.version, { impl: 'mondchat-onebot', version: '0.2.0', onebot_version: '12' })
const beat = metaHeartbeatEvent({ selfId: 1, intervalMs: 15000 })
assert.equal(beat.detail_type, 'heartbeat')
assert.equal(beat.interval, 15000)

// OneBot access token
const req = (url, headers = {}) => ({ url, headers })
assert.equal(isAuthorized(req('/'), ''), true)
assert.equal(isAuthorized(req('/?access_token=t'), 't'), true)
assert.equal(isAuthorized(req('/'), 't'), false)
assert.equal(isAuthorized(req('/', { authorization: 'Bearer t' }), 't'), true)

console.log('[onebot] selftest ok')
process.exit(0)
