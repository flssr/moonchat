// Dispatch WS 客户端：二进制 Protobuf 帧、认证、READY、心跳与断开回调。
// 只负责“一条连接”的生命周期；重连、换凭据和 OneBot 事件广播在 bridge.mjs 里。
import protobuf from 'protobufjs'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'

const root = await protobuf.load(fileURLToPath(new URL('./ws.proto', import.meta.url)))
const ClientFrame = root.lookupType('mondchat.ws.ClientFrame')
const ServerFrame = root.lookupType('mondchat.ws.ServerFrame')

function varint(value) {
    const bytes = []
    let n = value
    while (n >= 0x80) {
        bytes.push((n & 0x7f) | 0x80)
        n >>>= 7
    }
    bytes.push(n)
    return Buffer.from(bytes)
}

function readVarint(buffer, offset) {
    let value = 0
    let shift = 0
    let index = offset
    while (index < buffer.length && shift <= 28) {
        const byte = buffer[index++]
        value |= (byte & 0x7f) << shift
        if (byte < 0x80) return { value, offset: index }
        shift += 7
    }
    throw new Error('Dispatch 帧长度前缀不合法')
}

/** 一帧 = varint32 长度前缀 + Protobuf 字节。 */
export function encodeClientFrame(payload) {
    const body = ClientFrame.encode(payload).finish()
    return Buffer.concat([varint(body.length), Buffer.from(body)])
}

/** 只给测试与本地 mock 服务用。 */
export function encodeServerFrame(payload) {
    const body = ServerFrame.encode(payload).finish()
    return Buffer.concat([varint(body.length), Buffer.from(body)])
}

function decodeFrame(buffer, type) {
    const raw = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer)
    const { value: length, offset } = readVarint(raw, 0)
    if (length <= 0 || length > 1 << 20 || offset + length > raw.length) {
        throw new Error('Dispatch 帧长度不合法')
    }
    return type.decode(raw.subarray(offset, offset + length))
}

export function decodeServerFrame(buffer) {
    return decodeFrame(buffer, ServerFrame)
}

/** 只给测试与本地 mock 服务用。 */
export function decodeClientFrame(buffer) {
    return decodeFrame(buffer, ClientFrame)
}

/** protobufjs 把 int64 解成 Long；桥只关心十进制字符串。 */
export function asString(value) {
    return value == null ? '' : String(value)
}

function asInt(value) {
    if (value == null) return 0
    if (typeof value === 'number') return value
    if (typeof value.toNumber === 'function') {
        const n = value.toNumber()
        return Number.isSafeInteger(n) ? n : 0
    }
    return Number(value) || 0
}

export function toWsUrl(gatewayUrl) {
    const url = String(gatewayUrl ?? '').trim()
    if (url.startsWith('ws://') || url.startsWith('wss://')) return url
    if (url.startsWith('https://')) return `wss://${url.slice('https://'.length)}`
    if (url.startsWith('http://')) return `ws://${url.slice('http://'.length)}`
    return `ws://${url}`
}

function toMessage(frame) {
    const m = frame.messageCreated
    return {
        messageId: asString(m.messageId),
        conversationId: asString(m.conversationId),
        convSeq: asInt(m.convSeq),
        senderId: asString(m.senderId),
        text: String(m.text ?? ''),
        sentAt: String(m.createdAt ?? ''),
        conversationType: String(m.conversationType ?? ''),
        conversationRef: asString(m.conversationRef),
        clientMessageId: m.clientMessageId == null ? null : String(m.clientMessageId),
        unreadDelta: asInt(m.unreadDelta),
    }
}

/**
 * 新建一条 Dispatch 连接。`start()` 在收到 READY 后 resolve；
 * READY 前断开/超时 reject。READY 后断开调用 `onClose(error)` 一次。
 */
export function createDispatchConnection({
    gatewayUrl,
    credential,
    onMessage,
    onReady,
    onClose,
    WebSocketImpl = WebSocket,
}) {
    let socket = null
    let stopped = false
    let ready = false
    let closeNotified = false
    let heartbeat = null
    let heartbeatMs = 10_000
    let lastInbound = 0

    let readyResolve = null
    let readyReject = null

    function settleReady(error) {
        if (ready) return
        ready = true
        if (error) readyReject?.(error)
        else readyResolve?.()
        readyResolve = null
        readyReject = null
    }

    function cleanup() {
        if (heartbeat) clearInterval(heartbeat)
        heartbeat = null
        socket = null
    }

    /** 先保留当前 socket 再清理状态，确保底层连接真的关闭。 */
    function closeSocket() {
        const current = socket
        cleanup()
        try {
            current?.close()
        } catch {
            // 已经关闭。
        }
    }

    function fail(error) {
        if (stopped) return
        stopped = true
        closeSocket()
        if (!ready) {
            settleReady(error instanceof Error ? error : new Error(String(error)))
            return
        }
        if (closeNotified) return
        closeNotified = true
        onClose?.(error)
    }

    function beat() {
        if (stopped || !ready) return
        if (Date.now() - lastInbound > heartbeatMs * 2) {
            fail(new Error('Dispatch 心跳超时'))
            return
        }
        socket?.send(encodeClientFrame({ heartbeat: {} }))
    }

    function handle(raw) {
        if (stopped) return
        lastInbound = Date.now()
        let frame
        try {
            frame = decodeServerFrame(raw)
        } catch (error) {
            fail(error)
            return
        }
        if (frame.ready) {
            if (ready) {
                fail(new Error('Dispatch 重复 READY'))
                return
            }
            heartbeatMs = Math.max(1000, asInt(frame.ready.heartbeatIntervalMs) || 10_000)
            const interval = heartbeatMs
            settleReady(null)
            heartbeat = setInterval(beat, interval)
            heartbeat.unref?.()
            onReady?.({ heartbeatIntervalMs: heartbeatMs })
            return
        }
        if (!ready) {
            fail(new Error('Dispatch READY 前收到业务帧'))
            return
        }
        if (frame.heartbeatAck) return
        if (frame.messageCreated) {
            try {
                onMessage?.(toMessage(frame))
            } catch (error) {
                // 单条事件解析失败不该断开读通道。
                console.error('[onebot] 处理消息失败：', error?.message ?? error)
            }
            return
        }
        if (frame.protocolError) {
            fail(new Error(`Dispatch 协议错误：${frame.protocolError.code}`))
        }
    }

    async function start() {
        stopped = false
        ready = false
        closeNotified = false
        lastInbound = Date.now()
        socket = new WebSocketImpl(toWsUrl(gatewayUrl))
        socket.on('message', (data) => handle(data))
        socket.on('close', () => fail(new Error('Dispatch 连接已关闭')))
        socket.on('error', (error) => fail(error))

        const opened = new Promise((resolve, reject) => {
            socket.once('open', resolve)
            socket.once('error', reject)
        })
        const readyPromise = new Promise((resolve, reject) => {
            readyResolve = resolve
            readyReject = reject
        })

        let authTimer
        try {
            await opened
            lastInbound = Date.now()
            socket.send(encodeClientFrame({ authenticate: { jwt: credential } }))
            authTimer = setTimeout(() => {
                fail(new Error('Dispatch 在 10 秒内没有 READY'))
            }, 10_000)
            authTimer.unref?.()
            await readyPromise
            clearTimeout(authTimer)
        } catch (error) {
            clearTimeout(authTimer)
            fail(error)
            throw error
        }
    }

    /** 私聊输入状态：只发一帧，连接没 READY 就丢掉。Dispatch 按连接 1 秒节流。 */
    function sendTyping(peerAccountId) {
        if (stopped || !ready) return false
        try {
            socket?.send(encodeClientFrame({ typing: { peerAccountId: String(peerAccountId) } }))
            return true
        } catch {
            return false
        }
    }

    function stop() {
        stopped = true
        closeSocket()
        settleReady(new Error('Dispatch 连接已停止'))
    }

    return {
        start,
        stop,
        isReady: () => ready,
        sendTyping,
    }
}
