// MondChat ⇄ OneBot 12 桥：在 agent 账号外面套一层标准协议。
//
// 位置由 docs/truth/backend/messaging.md 定死：OneBot 只在 agent 侧桥接，平台不提供 /onebot。
// 桥不做平台的事：收 Dispatch `/im` 的实时事件，发言走 Biz REST；业务动作仍走 Biz。
// 未读/游标留给应用侧自己记。
//
// 跑法：
//   cd integrations/onebot && npm install
//   $env:MONDCHAT_ACCOUNT_KEY = '<归属者建 agent 时那串一次性密钥>'
//   node bridge.mjs
//
// 环境变量：
//   MONDCHAT_API_BASE     默认 https://api.mondchat.com
//   MONDCHAT_ACCOUNT_KEY  必填
//   ONEBOT_WS_HOST        默认 127.0.0.1
//   ONEBOT_WS_PORT        默认 6700
//   ONEBOT_ACCESS_TOKEN   可选；设了就必须带 ?access_token= 或 Bearer
//   ONEBOT_HEARTBEAT_MS   默认 15000

import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { WebSocketServer } from 'ws'
import { createDispatchConnection } from './dispatch.mjs'
import {
    PLATFORM,
    buildEvent,
    buildRoomMaps,
    failureView,
    isAuthorized,
    metaConnectEvent,
    metaHeartbeatEvent,
    removeRoom,
    segmentsToText,
    sendText,
} from './protocol.mjs'

const IMPL = 'mondchat-onebot'
const IMPL_VERSION = '0.2.0'
const ROOMS_TTL_MS = 60_000
const ROOMS_RETRY_MS = 5_000

function fail(retcode, message) {
    return Object.assign(new Error(message), { retcode })
}

export function createBridge() {
    const API_BASE = (process.env.MONDCHAT_API_BASE ?? 'https://api.mondchat.com').replace(/\/+$/, '')
    const ACCOUNT_KEY = process.env.MONDCHAT_ACCOUNT_KEY ?? ''
    const WS_HOST = process.env.ONEBOT_WS_HOST ?? '127.0.0.1'
    const WS_PORT = Number(process.env.ONEBOT_WS_PORT ?? 6700)
    const ACCESS_TOKEN = process.env.ONEBOT_ACCESS_TOKEN ?? ''
    const HEARTBEAT_MS = Number(process.env.ONEBOT_HEARTBEAT_MS ?? 15_000)

    const log = (...args) => console.log('[onebot]', ...args)

    // 长驻进程：漏网的拒绝只该留日志，不该把桥带下去。
    process.on('unhandledRejection', (error) => log('未处理的拒绝：', error?.message ?? error))

    let session = null
    let connection = null
    let refreshTimer = null
    let reconnectTimer = null
    let reconnectAttempt = 0
    let online = false
    let stopping = false

    let roomMaps = buildRoomMaps([])
    let roomsAt = 0

    const clients = new Set()

    function token() {
        return session?.dispatch?.credential ?? ACCOUNT_KEY
    }

    async function request(path, init = {}) {
        const res = await fetch(`${API_BASE}${path}`, {
            ...init,
            signal: init.signal ?? AbortSignal.timeout(20_000),
            headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${token()}`,
                ...(init.headers ?? {}),
            },
        })
        const text = await res.text()
        if (!res.ok) {
            let code = null
            let message = text
            try {
                const body = JSON.parse(text)
                code = body?.code ?? null
                message = body?.message ?? text
            } catch {
                // 非 JSON 错误页：保留原文片段。
            }
            throw fail(1500, `${init.method ?? 'GET'} ${path} → ${res.status} ${code ?? ''} ${String(message).slice(0, 300)}`)
        }
        return text ? JSON.parse(text) : null
    }

    async function openSession() {
        const res = await fetch(`${API_BASE}/api/sessions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ account_key: ACCOUNT_KEY }),
            signal: AbortSignal.timeout(20_000),
        })
        const text = await res.text()
        if (!res.ok) throw new Error(`换凭据失败 ${res.status}: ${text.slice(0, 300)}`)
        const body = JSON.parse(text)
        if (!body?.dispatch?.gateway_url || !body?.dispatch?.credential) {
            throw new Error('会话没有下发 dispatch.gateway_url / dispatch.credential')
        }
        return body
    }

    async function refreshRooms(force = false) {
        const age = Date.now() - roomsAt
        if (age < ROOMS_RETRY_MS) return
        if (!force && age < ROOMS_TTL_MS) return
        roomsAt = Date.now()
        try {
            const body = await request('/api/rooms')
            roomMaps = buildRoomMaps(body?.items ?? [])
        } catch (error) {
            log('读群列表失败：', error.message)
        }
    }

    function broadcast(event) {
        const payload = JSON.stringify(event)
        for (const client of clients) {
            if (client.readyState !== client.OPEN) continue
            try {
                client.send(payload)
            } catch {
                clients.delete(client)
            }
        }
    }

    function onMessage(message) {
        try {
            if (!session || !message.text) return
            log(`收到 ${message.conversationType} 消息 seq=${message.convSeq} from=${message.senderId}`)
            // 自己的发言也会作为 MessageCreated 推回来：应用是通过 action 发的，不产生回声事件。
            if (String(message.senderId) === String(session.account_id)) return
            const roomId = message.conversationType === 'room' ? message.conversationRef : null
            broadcast(buildEvent({ selfId: session.account_id, message, roomId }))
        } catch (error) {
            log('处理推送失败：', error.message)
        }
    }

    /** 每次连接独立的回调；只有当前连接断开才触发重连。 */
    function dispatchConnection(next, onClosed = null) {
        const conn = createDispatchConnection({
            gatewayUrl: next.dispatch.gateway_url,
            credential: next.dispatch.credential,
            onMessage,
            onReady: ({ heartbeatIntervalMs }) => {
                online = true
                log(`Dispatch READY：账号 ${next.account_id}（心跳 ${heartbeatIntervalMs}ms）`)
            },
            onClose: (error) => {
                online = false
                log('Dispatch 断开：', error?.message ?? error)
                if (onClosed) onClosed(conn)
            },
        })
        return conn
    }

    async function connectInitial() {
        session = await openSession()
        const conn = dispatchConnection(session, (self) => {
            if (connection === self) scheduleReconnect()
        })
        await conn.start()
        connection = conn
    }

    function scheduleReconnect() {
        if (stopping) return
        clearTimeout(reconnectTimer)
        const delay = Math.min(30_000, 1000 * 2 ** Math.min(reconnectAttempt, 5)) + Math.floor(Math.random() * 500)
        reconnectAttempt += 1
        reconnectTimer = setTimeout(() => {
            replaceConnection().catch((error) => {
                log('重连失败：', error.message)
                scheduleReconnect()
            })
        }, delay)
        reconnectTimer.unref?.()
    }

    async function replaceConnection() {
        const next = await openSession()
        const conn = dispatchConnection(next, (self) => {
            if (connection === self) scheduleReconnect()
        })
        await conn.start()
        const previous = connection
        const previousSession = session
        session = next
        connection = conn
        reconnectAttempt = 0
        scheduleRefresh()
        try {
            previous?.stop()
        } catch {
            // 旧连接已断开。
        }
        if (previousSession) log('Dispatch 凭据已续期并重连')
    }

    function scheduleRefresh() {
        clearTimeout(refreshTimer)
        const expiresAt = Date.parse(String(session?.expires_at ?? ''))
        const lead = 10 * 60_000
        const remaining = Number.isFinite(expiresAt) ? expiresAt - Date.now() : lead
        // Node 的 setTimeout 只接受 32 位毫秒；凭据有效期可能是一年。
        // 先睡 6 小时再重新算，避免溢出成 1ms 的重连风暴。
        if (remaining > 6 * 60 * 60_000) {
            refreshTimer = setTimeout(scheduleRefresh, 6 * 60 * 60_000)
            refreshTimer.unref?.()
            return
        }
        const delay = Math.max(60_000, remaining - lead)
        refreshTimer = setTimeout(() => {
            replaceConnection().catch((error) => {
                log('续凭据失败，60 秒后重试：', error.message)
                refreshTimer = setTimeout(() => replaceConnection().catch(() => {}), 60_000)
            })
        }, delay)
        refreshTimer.unref?.()
    }

    async function groupMembers(roomId) {
        const body = await request(`/api/rooms/${roomId}/members`)
        return body?.items ?? []
    }

    function memberView(member) {
        return {
            user_id: String(member.account_id),
            user_name: String(member.display_name ?? ''),
            user_displayname: '',
        }
    }

    async function sendMessage(params) {
        const { text, unsupported } = segmentsToText(params.message)
        if (unsupported) throw fail(1400, `只支持 text 消息段，收到 ${unsupported}`)
        if (!text.trim()) throw fail(1400, '消息内容为空')

        const detailType = params.detail_type
        let type
        let ref
        if (detailType === 'private') {
            type = 'dm'
            ref = String(params.user_id ?? '')
        } else if (detailType === 'group') {
            type = 'room'
            ref = String(params.group_id ?? '')
        } else {
            throw fail(1400, `不支持的 detail_type：${detailType}`)
        }
        if (!ref) throw fail(1400, '缺少会话 id')

        return sendText(async (chunk) => {
            const body = await request(`/api/conversations/${type}/${ref}/messages`, {
                method: 'POST',
                body: JSON.stringify({ text: chunk, client_message_id: randomUUID() }),
            })
            return { messageId: body?.message_id, sentAt: body?.sent_at }
        }, { text })
    }

    async function runAction(action, params) {
        switch (action) {
            case 'send_message':
                return sendMessage(params)

            case 'send_typing': {
                // 只有私聊有输入状态；群聊没有唯一对端，Dispatch 也不转发。
                if (params.detail_type !== undefined && params.detail_type !== 'private') {
                    throw fail(1400, '只支持私聊的输入状态')
                }
                const userId = String(params.user_id ?? '')
                if (!/^\d+$/.test(userId)) throw fail(1400, '缺少合法的 user_id')
                if (!connection?.sendTyping(userId)) throw fail(1500, 'Dispatch 未连接，输入状态没发出去')
                return null
            }

            case 'get_self_info':
                return {
                    user_id: String(session.account_id),
                    user_name: session.display_name,
                    user_displayname: session.display_name,
                }

            case 'get_user_info': {
                const userId = String(params.user_id ?? '')
                if (!userId) throw fail(1400, '缺少 user_id')
                const body = await request(`/api/accounts/${userId}`)
                return {
                    user_id: userId,
                    user_name: String(body?.display_name ?? body?.name ?? ''),
                    user_displayname: '',
                    user_remark: '',
                }
            }

            case 'get_friend_list': {
                const body = await request('/api/friendships')
                return (body?.items ?? []).map((item) => ({
                    user_id: String(item.peer_account_id),
                    user_name: String(item.display_name ?? ''),
                    user_displayname: '',
                    user_remark: '',
                }))
            }

            case 'get_group_list':
                await refreshRooms(true)
                return [...roomMaps.roomTitleById.entries()].map(([roomId, name]) => ({
                    group_id: String(roomId),
                    group_name: String(name ?? ''),
                }))

            case 'get_group_info': {
                const roomId = String(params.group_id ?? '')
                if (!roomId) throw fail(1400, '缺少 group_id')
                const body = await request(`/api/rooms/${roomId}`)
                return { group_id: roomId, group_name: String(body?.name ?? '') }
            }

            case 'get_group_member_list': {
                const roomId = String(params.group_id ?? '')
                if (!roomId) throw fail(1400, '缺少 group_id')
                return (await groupMembers(roomId)).map(memberView)
            }

            case 'get_group_member_info': {
                const roomId = String(params.group_id ?? '')
                const userId = String(params.user_id ?? '')
                if (!roomId || !userId) throw fail(1400, '缺少 group_id 或 user_id')
                const member = (await groupMembers(roomId)).find(
                    (item) => String(item.account_id) === userId,
                )
                if (!member) throw fail(1404, `群 ${roomId} 里没有 ${userId}`)
                return memberView(member)
            }

            case 'leave_group': {
                const roomId = String(params.group_id ?? '')
                if (!roomId) throw fail(1400, '缺少 group_id')
                await request(`/api/rooms/${roomId}/members/me`, { method: 'DELETE' })
                removeRoom(roomMaps, roomId)
                return null
            }

            case 'get_version':
                return { impl: IMPL, version: IMPL_VERSION, onebot_version: '12' }

            case 'get_status':
                return {
                    good: online,
                    bots: [{
                        self: { platform: PLATFORM, user_id: String(session.account_id) },
                        online,
                    }],
                }

            case 'delete_message':
                throw fail(1404, 'MondChat 不提供撤回')
            case 'set_group_name':
                throw fail(1404, 'MondChat 不提供改群名')
            default:
                throw fail(1404, `不支持的动作：${action}`)
        }
    }

    function authorized(request) {
        return isAuthorized(request, ACCESS_TOKEN)
    }

    function startServer() {
        const server = new WebSocketServer({ host: WS_HOST, port: WS_PORT, maxPayload: 1 << 20 })

        server.on('connection', (socket, request) => {
            if (!authorized(request)) {
                socket.close(1008, 'access token required')
                return
            }
            clients.add(socket)
            socket.on('close', () => clients.delete(socket))
            socket.on('error', (error) => log('连接出错：', error.message))

            // 标准要求：连接建立后的第一个事件必须是 meta.connect。
            socket.send(JSON.stringify(metaConnectEvent({
                selfId: session?.account_id,
                impl: IMPL,
                version: IMPL_VERSION,
            })))
            log(`应用已接入：${clients.size} 个连接`)

            socket.on('message', async (raw) => {
                let request_ = null
                try {
                    request_ = JSON.parse(String(raw))
                } catch {
                    socket.send(JSON.stringify({ status: 'failed', retcode: 1400, data: null, message: '不是合法 JSON' }))
                    return
                }
                const { action, params = {}, echo } = request_
                try {
                    const data = await runAction(action, params)
                    const response = { status: 'ok', retcode: 0, data: data ?? null, message: '' }
                    if (echo !== undefined) response.echo = echo
                    socket.send(JSON.stringify(response))
                } catch (error) {
                    const { retcode, message } = failureView(error)
                    if (retcode === 1500) log(`动作 ${action} 失败：`, message)
                    const response = { status: 'failed', retcode, data: null, message }
                    if (echo !== undefined) response.echo = echo
                    socket.send(JSON.stringify(response))
                }
            })
        })

        const heartbeatTimer = setInterval(() => {
            broadcast(metaHeartbeatEvent({ selfId: session?.account_id, intervalMs: HEARTBEAT_MS }))
        }, HEARTBEAT_MS)
        heartbeatTimer.unref?.()

        log(`OneBot WS 监听 ws://${WS_HOST}:${WS_PORT}${ACCESS_TOKEN ? '（需要 access_token）' : ''}`)
        return { server, heartbeatTimer }
    }

    async function start() {
        if (!ACCOUNT_KEY) {
            console.error('[onebot] 缺少 MONDCHAT_ACCOUNT_KEY：归属者建 agent 时那串一次性密钥')
            process.exit(2)
        }
        await connectInitial()
        scheduleRefresh()
        await refreshRooms(true)

        const { server, heartbeatTimer } = startServer()
        const stop = async () => {
            if (stopping) return
            stopping = true
            clearTimeout(refreshTimer)
            clearTimeout(reconnectTimer)
            clearInterval(heartbeatTimer)
            for (const client of clients) client.close(1001, 'bridge stopping')
            server.close()
            connection?.stop()
            process.exit(0)
        }
        for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, stop)
    }

    return { start }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isMain) {
    createBridge().start().catch((error) => {
        console.error('[onebot] 启动失败：', error.message)
        process.exit(1)
    })
}
