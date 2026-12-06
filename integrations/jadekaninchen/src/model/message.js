// 入站消息：从 OneBot 事件解析成实体，队列有上限，丢了多少要如实记着。
import { conversationKey } from './conversation.js'

export const QUEUE_LIMIT = 50
const TEXT_LIMIT = 2_000

export const REPLY_CHUNK_LIMIT = 120
export const REPLY_CHUNK_MAX = 6
export const REPLY_CHUNK_DELAY_MS = 400

const codePoints = (text) => [...String(text ?? '')]

/**
 * 把一条长回复拆成更像真人连发的几条。
 * - 先认显式 `|||` 分隔；
 * - 否则按句号/问号/感叹号/换行分组，单组不超过 limit；
 * - 超长单句在逗号/空格处硬切；
 * - 最多 maxParts 条，多出来的并进最后一条（桥还会按 500 再切）。
 * 纯函数，方便 selftest 直接断言。
 */
export function splitReplyText(text, { limit = REPLY_CHUNK_LIMIT, maxParts = REPLY_CHUNK_MAX } = {}) {
    const source = String(text ?? '').trim()
    if (!source) return []
    const size = Math.max(20, Math.min(500, Number(limit) || REPLY_CHUNK_LIMIT))
    const cap = Math.max(1, Math.min(12, Number(maxParts) || REPLY_CHUNK_MAX))
    if (source.includes('|||')) {
        const parts = source.split('|||').map((part) => part.trim()).filter(Boolean)
            .flatMap((part) => splitReplyText(part, { limit: size, maxParts: cap }))
        if (parts.length > cap) {
            return [...parts.slice(0, cap - 1), parts.slice(cap - 1).join('')]
        }
        return parts
    }
    if (codePoints(source).length <= size) return [source]

    const pieces = source.match(/[^。！？!?…~\n]+[。！？!?…~]?|\n+/g) ?? [source]
    const chunks = []
    let current = ''
    const flush = () => {
        const value = current.trim()
        if (value) chunks.push(value)
        current = ''
    }
    const pushLong = (piece) => {
        let rest = piece
        while (codePoints(rest).length > size) {
            const points = codePoints(rest)
            const window = points.slice(0, size).join('')
            const cuts = ['，', ',', '、', ' ', '；', ';']
                .map((mark) => window.lastIndexOf(mark))
            const at = Math.max(...cuts)
            const cut = at > Math.floor(size * 0.45) ? at + 1 : size
            const head = points.slice(0, cut).join('').trim()
            if (head) chunks.push(head)
            rest = points.slice(cut).join('').trim()
        }
        current = rest
    }

    for (const raw of pieces) {
        const piece = raw.trim()
        if (!piece) continue
        if (!current) {
            if (codePoints(piece).length > size) pushLong(piece)
            else current = piece
            continue
        }
        if (codePoints(current).length + codePoints(piece).length <= size) {
            current += piece
            continue
        }
        flush()
        if (codePoints(piece).length > size) pushLong(piece)
        else current = piece
    }
    flush()

    if (chunks.length > cap) {
        return [...chunks.slice(0, cap - 1), chunks.slice(cap - 1).join('')]
    }
    return chunks
}


/**
 * 一条 OneBot 12 消息事件 → { conversation, message } | null。
 * 群聊被关掉或不在白名单里时直接返回 null（连唤醒都不该发生）；空文本也丢。
 * 白名单为空数组表示不限制。
 */
export function parseInbound(event, { groupsEnabled = true, groupWhitelist = [] } = {}) {
    if (!event || event.type !== 'message') return null
    const group = event.detail_type === 'group'
    const kind = group ? 'group' : 'private'
    const id = String((group ? event.group_id : event.user_id) ?? '')
    const userId = String(event.user_id ?? '')
    if (!id || !userId) return null
    if (group && (!groupsEnabled || (groupWhitelist.length > 0 && !groupWhitelist.includes(Number(id))))) {
        return null
    }
    const text = (event.message ?? [])
        .filter((segment) => segment?.type === 'text')
        .map((segment) => String(segment.data?.text ?? ''))
        .join('')
    if (!text.trim()) return null
    return {
        conversation: conversationKey(kind, id),
        message: {
            messageId: String(event.message_id ?? ''),
            userId,
            text: text.slice(0, TEXT_LIMIT),
            at: Number(event.time ?? 0),
        },
    }
}

/** 出站消息段 → 纯文本；记忆只存文字，非文本段不参与。 */
export function textOfSegments(segments) {
    if (typeof segments === 'string') return segments
    return (Array.isArray(segments) ? segments : [])
        .filter((segment) => segment?.type === 'text')
        .map((segment) => String(segment.data?.text ?? ''))
        .join('')
}

/** 队列丢掉的条数要写进工具结果，别让 agent 以为拿到的就是全部。 */
export function lossNote(count) {
    return count > 0 ? `（另有 ${count} 条更早的消息因积压被丢弃）` : ''
}

/** `[时间] 名字(id): 正文` 一行一条。 */
export function formatMessages(messages, nameOf) {
    return messages.map((item) => {
        const at = item.at ? new Date(item.at * 1000).toISOString() : ''
        const name = nameOf(item.userId)
        const who = name ? `${name}(${item.userId})` : item.userId
        return `[${at}] ${who}: ${item.text}`
    })
}
