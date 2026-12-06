// 端到端联调：真实 mock-onebot WebSocket + Jadekaninchen 的 bridge 客户端/服务/记忆/人格路由。
// 不连 DSH，也不连真 IM；用假宿主提供会话、工具和一次假模型调用。
// 跑法：node ws-integration.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createMockServer } from './mock-onebot.mjs'
import { createRuntime } from './index.js'

const LLM_OUTPUT = JSON.stringify({
    summary: '刚才在聊咖啡',
    facts: [{
        text: '测试用户喜欢喝咖啡',
        subject: '100000004',
        subjectName: '测试用户',
        importance: 0.9,
    }],
})

function makeHost() {
    const state = {
        prompts: [],
        routes: new Map(),
        tools: new Map(),
        live: new Set(),
        sent: [],
    }
    const tools = {
        register(def) {
            state.tools.set(def.name, def)
            return () => state.tools.delete(def.name)
        },
    }
    const sessionController = {
        async create() {
            const sessionId = `ws-session-${state.live.size + 1}`
            state.live.add(sessionId)
            return { sessionId }
        },
        async resolveAgent(id) {
            return { agent: { id, ctx: { tools } } }
        },
        async prompt(request) {
            state.prompts.push(request)
            return { accepted: true }
        },
        async rename() {},
        async selectModel() {},
    }
    const ctx = {
        on: () => () => {},
        get: (key) => {
            if (key === 'connection') {
                return {
                    fetch: {
                        register(route) {
                            state.routes.set(route.path, route)
                            return () => state.routes.delete(route.path)
                        },
                    },
                }
            }
            if (key === 'permissionPresets') {
                return { catalog: () => ({ options: [] }), resolve: () => null, set: () => {} }
            }
            if (key === 'configEditor') {
                return {
                    entries: () => [{ id: 'jadekaninchen', name: 'jadekaninchen' }],
                    async edit(entry, change) {
                        state.sent.push({ entry: entry.id, config: change({}, {}) })
                    },
                }
            }
            if (key === 'agentDefaultModel') {
                return { currentSelection: () => ({ provider: 'test', model: 'test' }) }
            }
            return undefined
        },
        effect: (fn) => {
            const disposer = fn()
            state.disposers = [...(state.disposers || []), disposer]
            return disposer
        },
        provide: () => {},
        tools: { register: () => { throw new Error('不能注册全局工具') } },
        sessions: { get: (id) => (state.live.has(id) ? { id } : undefined) },
        sessionController,
        llm: {
            async *stream() {
                yield { type: 'text-delta', text: LLM_OUTPUT }
                yield { type: 'finish', reason: { kind: 'stop' } }
            },
        },
    }
    return { ctx, state }
}

async function waitFor(check, label, timeoutMs = 5_000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        if (check()) return
        await new Promise((resolve) => setTimeout(resolve, 25))
    }
    throw new Error(`等待超时：${label}`)
}

const home = mkdtempSync(join(tmpdir(), 'jadekaninchen-ws-'))
const mock = await createMockServer({ port: 0, log: () => {} })
const host = makeHost()
const rt = createRuntime(host.ctx, {
    home,
    bridge: `ws://127.0.0.1:${mock.port}`,
    wakeDebounceMs: 0,
    memory: { auto: false, compressMessages: 2, tailMessages: 2 },
    persona: 'jadekaninchen',
})
rt.start()

try {
    await waitFor(() => mock.clientCount() === 1, '插件连上 mock 桥')
    await waitFor(() => rt.status().bridge.connection === 'connected', '桥连接状态')
    assert.equal(rt.status().config.persona, 'jadekaninchen')
    assert.ok(rt.status().personas.some((item) => item.id === 'jadekaninchen'))

    const key = 'private:100000004'
    for (const [id, text] of [['m1', '第一句'], ['m2', '第二句'], ['m3', '第三句'], ['m4', '第四句']]) {
        mock.emitMessage({ text, messageId: id, userId: '100000004' })
    }
    await waitFor(() => rt.service.memory.recent(key).length === 4, '四条原话进记忆')
    await waitFor(() => host.state.prompts.length > 0, '消息触发唤醒')
    const firstPrompt = host.state.prompts.at(-1).content[0].text
    assert.match(firstPrompt, /^<wake /)
    assert.match(firstPrompt, /<task>/)
    assert.doesNotMatch(firstPrompt, /<context>/)
    assert.ok(!firstPrompt.includes('<persona>'), '人格走工作区 AGENTS.md')
    assert.match(readFileSync(join(rt.service.engine().workspace, 'AGENTS.md'), 'utf8'), /Jadekaninchen/)

    const compressed = await rt.service.compressNow(key)
    assert.equal(compressed.summary, '刚才在聊咖啡')
    assert.equal(rt.service.memorySummary(key), '刚才在聊咖啡')
    assert.equal(rt.service.recallFacts(key, { query: '咖啡' })[0].text, '测试用户喜欢喝咖啡')

    mock.emitMessage({ text: '再聊一句', messageId: 'm5', userId: '100000004' })
    await waitFor(() => host.state.prompts.length > 1, '压缩后再唤醒')
    const memoryPrompt = host.state.prompts.at(-1).content[0].text
    assert.match(memoryPrompt, /mondchat_recall/)
    assert.ok(!memoryPrompt.includes('<memory>'), '极简唤醒不重复记忆')

    const recall = host.state.tools.get('mondchat_recall')
    assert.ok(recall)
    const recallText = await recall.execute({ query: '咖啡' })
    assert.match(recallText, /【短期】刚才在聊咖啡/)
    assert.match(recallText, /【长期】测试用户喜欢喝咖啡/)

    const sent = await rt.service.send(key, [{ type: 'text', data: { text: '收到' } }])
    assert.equal(typeof sent.message_id, 'string')
    assert.equal(rt.service.memory.recent(key).at(-1).text, '收到')

    const personaRoute = host.state.routes.get('/api/mondchat/personas')
    const read = await (await personaRoute.fetch({
        json: async () => ({ action: 'read', id: 'jadekaninchen' }),
    })).json()
    assert.match(read.persona.body, /Jadekaninchen/)
    const saved = await (await personaRoute.fetch({
        json: async () => ({
            action: 'save',
            id: 'ws-persona',
            name: '联调人格',
            description: 'WS 联调',
            tags: ['ws'],
            body: '## 身份\n联调',
        }),
    })).json()
    assert.equal(saved.persona.id, 'ws-persona')
    const removed = await (await personaRoute.fetch({
        json: async () => ({ action: 'delete', id: 'ws-persona' }),
    })).json()
    assert.ok(!removed.personas.some((item) => item.id === 'ws-persona'))

    console.log('[jadekaninchen] ws-integration ok')
} finally {
    rt.service.dispose()
    await mock.close()
}

// ---- 多账号：两个 mock 桥各连一个账号，消息和唤醒不串线 ----

{
    const multiHome = mkdtempSync(join(tmpdir(), 'jadekaninchen-ws-multi-'))
    const mockA = await createMockServer({ port: 0, log: () => {} })
    const mockB = await createMockServer({ port: 0, log: () => {} })
    const multiHost = makeHost()
    const multi = createRuntime(multiHost.ctx, {
        home: multiHome,
        bridge: `ws://127.0.0.1:${mockA.port}`,
        wakeDebounceMs: 0,
        persona: 'jadekaninchen',
    }, { isPortFree: async () => true })
    const added = await multi.service.addAccount({
        label: '二号',
        accountKey: 'multi-key',
        bridge: `ws://127.0.0.1:${mockB.port}`,
        start: false,
    })
    const second = added.account.id
    multi.start()

    try {
        await waitFor(() => mockA.clientCount() === 1 && mockB.clientCount() === 1, '两个桥都连上')
        await waitFor(() => multi.status().bridge.connection === 'connected'
            && multi.status(second).bridge.connection === 'connected', '两个账号都在线')

        mockB.emitMessage({ text: '只在二号', messageId: 'b1', userId: '100000004' })
        await waitFor(() => multi.status(second).conversations.length === 1, '二号有会话')
        assert.equal(multi.status().conversations.length, 0, '默认账号不串二号的消息')
        assert.equal(multi.service.engine(second).memory.recent('private:100000004').length, 1)
        await waitFor(() => multiHost.state.prompts.length > 0, '二号被唤醒')
        assert.match(multiHost.state.prompts.at(-1).content[0].text, /self="二号"/)

        const sent = await multi.service.engine(second).send('private:100000004', [
            { type: 'text', data: { text: '收到' } },
        ])
        assert.equal(typeof sent.message_id, 'string')
        assert.equal(multi.service.engine(second).memory.recent('private:100000004').at(-1).text, '收到')

        const scoped = await (await multiHost.state.routes.get('/api/mondchat/status').fetch({
            url: `http://x/api/mondchat/status?account=${second}`,
        })).json()
        assert.equal(scoped.account, second)
        assert.equal(scoped.accounts.length, 2)

        console.log('[jadekaninchen] ws-integration multi-account ok')
    } finally {
        multi.service.dispose()
        await mockA.close()
        await mockB.close()
    }
}
