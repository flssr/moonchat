// 纯桥逻辑：协议形状与切段/事件辅助，不 import 任何第三方依赖，selftest 可以直接跑。
import { randomUUID } from 'node:crypto'

export const PLATFORM = 'mondchat'
/** 与后端 `MessageRequests.SendRequest` 的 maxLength=500 保持一致。 */
export const TEXT_LIMIT = 500

/**
 * 按 UTF-16 码元切，与 Java `String.length()` 同口径（一个 emoji 算 2），
 * 并在边界避开代理对。所有分段都经 REST 发送，不重试。
 */
export function splitText(text, limit = TEXT_LIMIT) {
    const source = String(text ?? '')
    const parts = []
    let start = 0
    while (start < source.length) {
        let end = Math.min(start + limit, source.length)
        if (end < source.length && isLowSurrogate(source.charCodeAt(end))) end -= 1
        const part = source.slice(start, end)
        if (part.trim()) parts.push(part)
        start = end
    }
    return parts
}

function isLowSurrogate(code) {
    return code >= 0xdc00 && code <= 0xdfff
}

/** 群列表只用于展示群名；会话路由直接使用业务 `room_id`。 */
export function buildRoomMaps(rooms) {
    const roomTitleById = new Map()
    for (const room of rooms) {
        roomTitleById.set(String(room.room_id), String(room.name ?? ''))
    }
    return { roomTitleById }
}

export function removeRoom(roomMaps, roomId) {
    roomMaps.roomTitleById.delete(String(roomId))
}

/**
 * 一条 dispatch MessageCreated → OneBot 12 消息事件。
 * 群消息的 `group_id` 直接用业务 `conversation_ref`（= room_id）。
 */
export function buildEvent({ selfId, message, roomId }) {
    const text = String(message.text ?? '')
    const sentAt = Date.parse(String(message.sentAt ?? ''))
    const event = {
        id: randomUUID(),
        self: { platform: PLATFORM, user_id: String(selfId) },
        time: (Number.isFinite(sentAt) ? sentAt : Date.now()) / 1000,
        type: 'message',
        detail_type: roomId == null ? 'private' : 'group',
        sub_type: '',
        message_id: String(message.messageId ?? message.id ?? ''),
        message: [{ type: 'text', data: { text } }],
        alt_message: text,
        user_id: String(message.senderId ?? ''),
    }
    if (roomId != null) event.group_id = String(roomId)
    return event
}

/**
 * 按 500 切段调用注入的 `sendChunk`（REST 或测试替身），返回最后一条响应。
 * `sendChunk` 返回 `{ messageId, sentAt }`。
 */
export async function sendText(sendChunk, { text }) {
    let last = null
    for (const chunk of splitText(text)) {
        last = await sendChunk(chunk)
    }
    if (last == null) {
        throw Object.assign(new Error('消息内容为空'), { retcode: 1400 })
    }
    const sentAt = Date.parse(String(last.sentAt ?? ''))
    return {
        message_id: String(last.messageId ?? ''),
        time: (Number.isFinite(sentAt) ? sentAt : Date.now()) / 1000,
    }
}

/** Biz 错误码是字符串；OneBot 只认数字 retcode，保留原 message 给人看。 */
export function failureView(error) {
    const retcode = error?.retcode ?? error?.code ?? 1500
    const message = error?.retcode !== undefined
        ? error.message
        : error?.reason ?? error?.message ?? String(error)
    return {
        retcode: Number.isFinite(Number(retcode)) ? Number(retcode) : 1500,
        message: String(message),
    }
}

/**
 * OneBot 消息段 → 纯文本。平台没有图片/文件/语音，遇到非 text 段要显式报错，
 * 不能悄悄丢——应用会以为发出去了。
 */
export function segmentsToText(message) {
    if (typeof message === 'string') return { text: message, unsupported: null }
    const segments = Array.isArray(message) ? message : []
    const texts = []
    for (const segment of segments) {
        if (segment?.type !== 'text') {
            return { text: '', unsupported: String(segment?.type ?? 'unknown') }
        }
        texts.push(String(segment.data?.text ?? ''))
    }
    return { text: texts.join(''), unsupported: null }
}

export function metaConnectEvent({ selfId, impl, version }) {
    return {
        id: randomUUID(),
        self: { platform: PLATFORM, user_id: String(selfId ?? '') },
        time: Date.now() / 1000,
        type: 'meta',
        detail_type: 'connect',
        sub_type: '',
        version: { impl, version, onebot_version: '12' },
    }
}

export function metaHeartbeatEvent({ selfId, intervalMs }) {
    return {
        id: randomUUID(),
        self: { platform: PLATFORM, user_id: String(selfId ?? '') },
        time: Date.now() / 1000,
        type: 'meta',
        detail_type: 'heartbeat',
        sub_type: '',
        interval: intervalMs,
    }
}

/** 桥只绑回环，但一旦被转发出去，access_token 就是唯一一道门。 */
export function isAuthorized(request, token) {
    if (!token) return true
    const url = new URL(String(request?.url ?? '/'), `http://${request?.headers?.host ?? 'localhost'}`)
    if (url.searchParams.get('access_token') === token) return true
    return request?.headers?.authorization === `Bearer ${token}`
}
