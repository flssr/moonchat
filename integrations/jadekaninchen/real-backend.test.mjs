// 真实链路联调：Jadekaninchen 的 OneBot 客户端 → 真 OneBot 桥 → 真 Biz/Dispatch。
// 运行前启动 PG + Redis + Biz + Dispatch，并设置 MONDCHAT_E2E_API_BASE。
// 默认不被 npm test 执行，避免日常测试依赖外部后端。
import assert from 'node:assert/strict'
import { createBridge } from '../onebot/bridge.mjs'
import { createBridgeClient } from './src/bridge/client.js'

const api = (process.env.MONDCHAT_E2E_API_BASE ?? '').trim().replace(/\/+$/, '')
if (!api) {
    console.log('[jadekaninchen-real] skipped: MONDCHAT_E2E_API_BASE is not set')
    process.exit(0)
}

async function call(path, { method = 'GET', body, token } = {}) {
    const headers = {}
    if (token) headers.authorization = `Bearer ${token}`
    if (body !== undefined) headers['content-type'] = 'application/json'
    const response = await fetch(api + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await response.text()
    if (!response.ok) throw new Error(`${method} ${path} -> ${response.status}: ${text}`)
    return text ? JSON.parse(text) : null
}

async function register(suffix) {
    return call('/api/auth/register', {
        method: 'POST',
        body: { email: `plugin-e2e-${suffix}@example.com`, password: 'password1', display_name: `p-${suffix}`.slice(0, 20) },
    })
}

async function login(suffix) {
    return call('/api/auth/login', {
        method: 'POST',
        body: { email: `plugin-e2e-${suffix}@example.com`, password: 'password1' },
    })
}

async function waitFor(predicate, timeoutMs = 10_000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        const value = predicate()
        if (value) return value
        await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error('等待超时')
}

const suffix = Date.now().toString(36)
try {
    const owner = await register(`owner-${suffix}`)
    const ownerLogin = await login(`owner-${suffix}`)
    const peer = await register(`peer-${suffix}`)
    const peerLogin = await login(`peer-${suffix}`)
    const agent = await call('/api/agent-accounts', {
        method: 'POST',
        token: ownerLogin.token,
        body: { display_name: `pa-${suffix}`.slice(0, 20) },
    })

    await call('/api/friendships', {
        method: 'POST',
        token: peerLogin.token,
        body: { peer_account_id: agent.account_id },
    })
    await call(`/api/friendships/${peer.account_id}`, {
        method: 'POST',
        token: agent.account_key,
        body: { action: 'accept' },
    })

    process.env.MONDCHAT_API_BASE = api
    process.env.MONDCHAT_ACCOUNT_KEY = agent.account_key
    process.env.ONEBOT_WS_PORT = '26701'
    process.env.ONEBOT_HEARTBEAT_MS = '15000'
    const bridge = createBridge()
    await bridge.start()

    const events = []
    const statuses = []
    const client = createBridgeClient({
        url: 'ws://127.0.0.1:26701',
        onEvent: (event) => events.push(event),
        onStatus: (status) => statuses.push(status),
        log: () => {},
    })
    client.connect()
    await waitFor(() => statuses.includes('connected'))

    await call(`/api/conversations/dm/${agent.account_id}/messages`, {
        method: 'POST',
        token: peerLogin.token,
        body: { text: '插件真实入站', client_message_id: `plugin-in-${suffix}` },
    })
    const inbound = await waitFor(() => events.find((event) => event.type === 'message'))
    assert.equal(inbound.detail_type, 'private')
    assert.equal(String(inbound.user_id), String(peer.account_id))
    assert.equal(inbound.message[0].data.text, '插件真实入站')

    const outbound = `插件真实出站-${suffix}`
    const result = await client.call('send_message', {
        detail_type: 'private',
        user_id: String(peer.account_id),
        message: [{ type: 'text', data: { text: outbound } }],
    })
    assert.ok(result?.message_id)
    const history = await call(`/api/conversations/dm/${agent.account_id}/messages?limit=20`, {
        token: peerLogin.token,
    })
    assert.ok(history.messages.some((message) => message.text === outbound))

    client.close()
    console.log('[jadekaninchen-real] bridge client e2e ok')
    process.exit(0)
} catch (error) {
    console.error('[jadekaninchen-real] failed:', error?.message ?? error)
    process.exit(1)
}
