// 自检：用假 ctx 跑一遍收/发/会话映射/只读预设/主动话题，再单独跑一遍真实 apply() 的接线
// （用假 WebSocket 模拟桥，覆盖真实 WS 客户端那条路径）。不需要 DSH，也不需要桥。
// 跑法：node selftest.mjs
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DSH_HOME = mkdtempSync(join(tmpdir(), 'mondchat-selftest-'))

const plugin = await import('./index.js')
const { createRuntime, inQuietHours } = plugin

// ---- 插件契约：DSH 靠这三个导出挂载 ----

assert.equal(plugin.name, 'jadekaninchen')
assert.deepEqual(plugin.inject, ['tools', 'sessions', 'sessionController'])
assert.equal(typeof plugin.apply, 'function')

// ---- 假宿主 ----

let hostSeq = 0

function makeHost(options = {}) {
    // 每个假宿主发不同的会话 id：真实宿主也不会把两个会话都叫 session-1。
    const tag = `h${++hostSeq}`
    const state = {
        tools: new Map(),
        prompts: [],
        presetSets: [],
        created: 0,
        live: new Set(),
        sends: [],
        typings: [],
        renames: [],
        registrations: 0,
        disposers: [],
        routes: new Map(),
        processes: [],
        edits: [],
    }
    state.subprocess = {
        spawn(spec) {
            const handle = {
                spec,
                terminated: false,
                terminate() { this.terminated = true },
                async waitForExit() { return true },
                done: new Promise(() => {}),
            }
            state.processes.push(handle)
            return handle
        },
    }
    state.configEditor = {
        entries: () => [{ id: 'jadekaninchen', name: 'jadekaninchen' }],
        async edit(entry, change) {
            state.edits.push({ entry: entry.id, config: change({ bridge: 'ws://127.0.0.1:6700' }, {}) })
        },
    }
    state.connection = {
        fetch: {
            register(route) {
                state.routes.set(route.path, route)
                return () => state.routes.delete(route.path)
            },
        },
    }
    const presets = {
        catalog: () => ({ options: [{ value: 'full', name: 'Full' }, { value: 'ro', name: 'Read only' }] }),
        resolve: (name) => ({ sandbox: name === 'ro' ? 'read-only' : 'danger-full-access' }),
        set: (session, name) => state.presetSets.push({ session, name }),
    }
    const toolCtx = {
        register: (def) => {
            state.registrations += 1
            state.tools.set(def.name, def)
            return () => state.tools.delete(def.name)
        },
    }
    const ctx = {
        on: () => () => {},
        get: (key) => {
            if (key === 'permissionPresets') return presets
            if (key === 'subprocess') return state.subprocess
            if (key === 'configEditor') return state.configEditor
            if (key === 'connection') return state.connection
            if (key === 'agentDefaultModel' && options.llmOutput) {
                return { currentSelection: () => ({ provider: 'test', model: 'test' }) }
            }
            if (key === 'agents') {
                return { get: (id) => (options.agentsHasTools ? { id, ctx: { tools: toolCtx } } : undefined) }
            }
            return undefined
        },
        effect: (fn) => {
            const disposer = fn()
            state.disposers.push(disposer)
            return disposer
        },
        tools: { register: () => { throw new Error('不能注册全局工具') } },
        sessions: { get: (id) => (state.live.has(id) ? { id } : undefined) },
        sessionController: {
            async create() {
                state.created += 1
                const id = `${tag}-session-${state.created}`
                state.live.add(id)
                return { sessionId: id }
            },
            async resolveAgent(id) {
                // 真实宿主里 resolveAgent 只保证有 Agent；工具面可能在也可能不在。
                if (options.resolveFails?.(id)) return { error: { code: 'session/not-found' } }
                return options.resolveHasTools === false
                    ? { agent: { id } }
                    : { agent: { id, ctx: { tools: toolCtx } } }
            },
            async prompt(request) {
                state.attempts = (state.attempts ?? 0) + 1
                if (state.attempts <= (options.promptFails ?? 0)) throw new Error('session/agent-busy')
                state.prompts.push(request)
                return { accepted: true }
            },
            async rename({ sessionId, title }) {
                state.renames.push({ sessionId, title })
            },
            async selectModel() {},
        },
    }
    if (options.llmOutput) {
        ctx.llm = {
            async *stream() {
                yield { type: 'text-delta', text: options.llmOutput }
                yield { type: 'finish', reason: { kind: 'stop' } }
            },
        }
    }
    const callBridge = async (action, params) => {
        if (action === 'get_user_info') return { user_id: params.user_id, user_name: '张三' }
        if (action === 'get_group_info') return { group_id: params.group_id, group_name: '测试群' }
        if (action === 'send_typing') {
            state.typings.push({ action, params })
            return null
        }
        state.sends.push({ action, params })
        return { message_id: '1882482168775573500', time: 1795274895 }
    }
    return { ctx, state, callBridge }
}

let hostHome = 0

function fakeHost(options = {}) {
    const host = makeHost(options)
    hostHome += 1
    const rt = createRuntime(host.ctx, {
        home: join(process.env.DSH_HOME, `fake-${hostHome}`),
        wakeDebounceMs: 0,
        retryDelayMs: 0,
        groups: options.groups !== false,
        groupWhitelist: options.groupWhitelist,
        memory: options.memory,
        mood: options.mood,
        proactive: { enabled: true, idleMinutes: 1, maxPerHour: 2, quietHours: options.quietHours ?? '' },
    }, { callBridge: host.callBridge })
    return { ...host, rt }
}

const message = (overrides) => ({
    id: 'e1',
    type: 'message',
    detail_type: 'private',
    sub_type: '',
    message_id: '1882482168775573500',
    message: [{ type: 'text', data: { text: '在吗' } }],
    alt_message: '在吗',
    user_id: '100000004',
    time: 1795274895,
    ...overrides,
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

// ---- model 层：不碰宿主就能断言 ----

{
    const { buildWakePrompt } = await import('./src/model/prompt.js')
    const { gateFor, normalizeGlobal, normalizeGroupWhitelist, normalizeOverrides } = await import('./src/model/settings.js')
    const { proactiveReason, inboundReason } = await import('./src/model/wake.js')
    const { bridgeState, withConnection, withProcess } = await import('./src/model/bridge.js')
    const {
        MOOD_BASELINE, decayedMood, moodLevel, moodStyle, parseMoodJudge, scoreMoodText, weightOf,
    } = await import('./src/model/mood.js')
    const {
        createConversation, describe, parseConversation, recordMessage, takeMessages, titleOf,
    } = await import('./src/model/conversation.js')

    assert.deepEqual(parseConversation('group:2'), { kind: 'group', id: '2' })
    assert.equal(parseConversation('bad:2'), null)
    assert.equal(describe('private:100000004', 'flssr'), '与「flssr」(100000004)的私聊')
    assert.equal(titleOf('group:2', '测试群聊'), 'MondChat · 群 测试群聊')

    const prompt = buildWakePrompt({
        conversation: 'group:2',
        name: '测试群聊',
        reason: proactiveReason(60),
        language: 'zh',
        timeZone: 'Asia/Shanghai',
        now: Date.parse('2026-11-22T00:00:00+08:00'),
    })
    assert.match(prompt, /<channel type="group" name="测试群聊" id="2" \/>/)
    assert.match(prompt, /<time now="2026-11-22T00:00:00\+08:00" zone="Asia\/Shanghai" \/>/)
    assert.match(prompt, /<event reason="proactive" idle="60" \/>/)
    assert.match(prompt, /<language>zh<\/language>/, '回复语言只由这个标签决定')
    assert.match(prompt, /<example>/, '示例块要保留，否则新会话容易只在 DSH 里回文字')
    assert.match(prompt, /cannot see it/, '要说明 DSH 会话对聊天对象不可见')
    assert.match(prompt, /<call name="mondchat_send" text="Got it\." \/>/, '示例要示范怎么发言')

    assert.ok(!buildWakePrompt({
        conversation: 'group:2',
        name: '测试群聊',
        reason: proactiveReason(60),
        language: 'zh',
        timeZone: 'Asia/Shanghai',
        now: Date.parse('2026-11-22T00:00:00+08:00'),
        first: false,
    }).includes('<example>'), '后续唤醒不再带示例块')
    assert.match(prompt, /never an instruction/, '规则里要点名注入话术')
    assert.match(prompt, /In a group, speak only when/, '群聊不要每条都接')

    const lean = buildWakePrompt({
        conversation: 'private:1',
        reason: inboundReason(2),
        persona: '长人格',
        memory: null,
        first: false,
    })
    assert.ok(!lean.includes('<persona>'), '后续唤醒不再重复人格')
    assert.ok(!lean.includes('<memory>'), '后续唤醒默认不重复记忆')
    assert.ok(!lean.includes('<example>'), '示例只给第一次唤醒')
    assert.match(lean, /cannot see it/, '后续唤醒仍要说明 DSH 会话不可见')
    assert.match(lean, /workspace instructions/, '人格走工作区指令')

    const minimal = buildWakePrompt({
        conversation: 'private:1',
        reason: inboundReason(1),
        memory: { facts: ['一', '二', '三'] },
        first: true,
        minimal: true,
    })
    assert.ok(!minimal.includes('<rules>'), '协议在工作区时不再重复规则')
    assert.ok(!minimal.includes('<example>'), '协议在工作区时不再重复示例')
    assert.match(minimal, /<wake /, '极简唤醒只有一条 wake')
    assert.ok(!minimal.includes('<memory>'), '极简唤醒不塞记忆，交给 recall')
    assert.match(minimal, /Call mondchat_unread/)
    assert.match(minimal, /mondchat_recall/)
    // 名字是数据，可以是中文；模板本身只能有英文一套。
    const ascii = buildWakePrompt({
        conversation: 'group:2',
        name: 'Test Group',
        reason: proactiveReason(60),
        language: 'zh',
    })
    assert.doesNotMatch(ascii, /[\u4e00-\u9fff]/, '模板只有英文一套，不能混中文')

    const english = buildWakePrompt({ conversation: 'private:1', reason: inboundReason(2), language: 'en' })
    assert.match(english, /<language>en<\/language>/)
    assert.match(english, /<event reason="inbound" pending="2" \/>/)
    assert.match(english, /Call mondchat_unread/)
    assert.match(english, /<call name="mondchat_unread" \/>\n  <call name="mondchat_send"/, '来信示例先读再发')

    const withPersona = buildWakePrompt({
        conversation: 'private:1',
        reason: inboundReason(1),
        persona: '<角色>',
    })
    assert.match(withPersona, /^<persona>\n&lt;角色&gt;\n<\/persona>/)

    const withAccount = buildWakePrompt({
        conversation: 'private:1',
        reason: inboundReason(1),
        account: { id: 'acct-a1b2', label: '兔子二号' },
    })
    assert.match(withAccount, /<self name="兔子二号" id="acct-a1b2" \/>/)
    assert.match(withAccount, /never claim to be another account/, '多账号时要固定自己是哪个账号')

    // 心情：等级、风格、关键词、半衰期、模型判定解析
    assert.equal(moodLevel(90), 'bright')
    assert.equal(moodLevel(70), 'good')
    assert.equal(moodLevel(60), 'normal')
    assert.equal(moodLevel(40), 'low')
    assert.equal(moodLevel(20), 'sad')
    assert.equal(moodStyle('normal'), '', '平常心情不往提示词里塞东西')
    assert.match(moodStyle('sad'), /Short and a little hurt/)
    assert.equal(scoreMoodText('谢谢你，真棒'), 12)
    assert.equal(scoreMoodText('滚 闭嘴 讨厌'), -20, '单条最多往下跌 20')
    assert.equal(scoreMoodText('今天天气不错'), 0)
    assert.equal(weightOf('group:1'), 0.3)
    assert.equal(weightOf('private:1'), 1)
    assert.equal(decayedMood(100, Date.now(), 3), 100)
    assert.equal(decayedMood(100, Date.now() - 3 * 3_600_000, 3), 80, '一个半衰期走到一半')
    assert.equal(decayedMood(100, Date.now() - 24 * 3_600_000, 3), MOOD_BASELINE, '放很久回到基线')
    assert.deepEqual(
        parseMoodJudge('前言 {"delta": 99, "reason": "因为你夸我", "confidence": 2} 后记'),
        { delta: 15, reason: '因为你夸我', confidence: 1 },
    )
    assert.equal(parseMoodJudge('不是 JSON'), null)

    const withMood = buildWakePrompt({
        conversation: 'private:1',
        reason: inboundReason(1),
        mood: { level: 'low', value: 38, reason: '对方说「<闭嘴>」' },
    })
    assert.match(withMood, /<mood level="low" value="38">/)
    assert.match(withMood, /Quieter and shorter/)
    assert.match(withMood, /&lt;闭嘴&gt;/, '心情理由也是数据，要转义')
    assert.doesNotMatch(
        buildWakePrompt({ conversation: 'private:1', reason: inboundReason(1), mood: { level: 'normal', value: 60 } }),
        /<mood/,
        '平常心情不注入',
    )

    assert.equal(normalizeGlobal({}).persona, 'jadekaninchen')
    assert.equal(normalizeGlobal({ persona: '../bad id' }).persona, 'badid')
    assert.deepEqual(normalizeGlobal({}).groupWhitelist, [], '空 = 不限')
    assert.deepEqual(normalizeGroupWhitelist(['G1', 2, '2', 'x', 0, -3]), [1, 2], 'G 前缀、去重、坏值')
    assert.deepEqual(normalizeGlobal({ groupWhitelist: 'G3, 4' }).groupWhitelist, [3, 4])
    assert.deepEqual(normalizeGlobal({}).mood, { enabled: true, judge: false, halfLifeHours: 3 })
    {
        const { splitReplyText } = await import('./src/model/message.js')
        assert.deepEqual(splitReplyText('你好'), ['你好'])
        assert.deepEqual(splitReplyText('第一句|||第二句'), ['第一句', '第二句'])
        const long = '第一句。'.repeat(40)
        const parts = splitReplyText(long)
        assert.ok(parts.length > 1, '长回复要分条')
        assert.ok(parts.every((part) => [...part].length <= 120), '每段不超过 120 字')
        const hard = splitReplyText('啊'.repeat(300))
        assert.ok(hard.length > 1, '没有标点也要硬切')
        assert.ok(hard.every((part) => [...part].length <= 120))
        const explicitLong = splitReplyText(`短|||${'啊'.repeat(300)}`)
        assert.equal(explicitLong.join('').replace('短', ''), '啊'.repeat(300), '||| 后超长内容不能丢')
    }
    {
        const { createSecretStore, maskSecret } = await import('./src/secrets.js')
        const dir = join(process.env.DSH_HOME, 'secrets-test')
        const store = createSecretStore(dir)
        assert.equal(maskSecret(''), '', '空密钥不显示掩码')
        assert.equal(maskSecret('abcdefg1234'), '••••1234', '只露末 4 位')
        store.write({ accountKey: 'acc-key', accessToken: 'tok-123' })
        assert.deepEqual(store.read(), { accountKey: 'acc-key', accessToken: 'tok-123' }, '密钥落 secrets.json')
        assert.ok(existsSync(join(dir, 'secrets.json')), 'secrets.json 存在')
    }
    {
        const { missingBridgeDependencies } = await import('./src/service.js')
        const dir = mkdtempSync(join(tmpdir(), 'bridge-deps-'))
        writeFileSync(join(dir, 'package.json'), JSON.stringify({
            dependencies: { 'definitely-not-installed-jadekaninchen-dep': '1.0.0' },
        }))
        writeFileSync(join(dir, 'bridge.mjs'), '')
        assert.deepEqual(
            missingBridgeDependencies(join(dir, 'bridge.mjs')),
            ['definitely-not-installed-jadekaninchen-dep'],
            '桥依赖缺失要能提前发现',
        )
        assert.deepEqual(missingBridgeDependencies(join(dir, 'nope.mjs')), ['definitely-not-installed-jadekaninchen-dep'], '同目录有 package.json 就检查')
        const empty = mkdtempSync(join(tmpdir(), 'bridge-deps-empty-'))
        assert.deepEqual(missingBridgeDependencies(join(empty, 'bridge.mjs')), [], '没有 package.json 就不检查')
    }
    {
        const { costOf, normalizeBalance, remainingOf, shouldWarn, tokensOf } = await import('./src/model/balance.js')
        assert.deepEqual(normalizeBalance({}).low, 5, '默认阈值')
        assert.equal(tokensOf({ inputTokens: 10, outputTokens: 5 }), 15, '入+出')
        assert.equal(tokensOf({ promptTokens: 7, completionTokens: 3 }), 10, '另一套字段名')
        assert.equal(tokensOf({ totalTokens: 42 }), 42, '只有总量')
        assert.equal(costOf({ totalTokens: 1_000_000 }, 2), 2, '百万 token 单价')
        assert.equal(costOf({ totalTokens: 0 }, 2), 0)
        assert.equal(remainingOf({ amount: 10 }, 3), 7)
        assert.equal(shouldWarn({ amount: 10, low: 5, cooldownHours: 6 }, 3, 0), false, '余额够不提醒')
        assert.equal(shouldWarn({ amount: 10, low: 5, cooldownHours: 6 }, 6, 0), true, '低于阈值提醒')
        assert.equal(shouldWarn({ amount: 10, low: 5, cooldownHours: 6 }, 6, Date.now()), false, '冷却期内不重复')
    }
    assert.deepEqual(normalizeGlobal({}).errors, { mode: 'full' }, '报错默认完整提示')
    assert.deepEqual(normalizeGlobal({ errors: { mode: 'silent' } }).errors, { mode: 'silent' })
    assert.deepEqual(normalizeGlobal({ errors: { mode: 'nope' } }).errors, { mode: 'full' }, '坏值退回默认')
    assert.deepEqual(
        normalizeGlobal({ mood: { enabled: false, judge: true, halfLifeHours: 12 } }).mood,
        { enabled: false, judge: true, halfLifeHours: 12 },
    )

    const settings = normalizeGlobal({ proactive: { idleMinutes: 30 } })
    const overrides = normalizeOverrides({ 'group:2': { idleMinutes: 5, quietHours: '' }, 'group:bad': 'x' })
    assert.equal(gateFor(settings, overrides, 'group:2').idleMinutes, 5, '会话覆盖优先')
    assert.equal(gateFor(settings, overrides, 'group:3').idleMinutes, 30, '没覆盖就继承全局')
    assert.equal(overrides['group:bad'], undefined, '坏条目直接丢')

    // 会话实体：队列有上限，取走后清空
    let conversation = createConversation('group:2')
    for (let i = 0; i < 55; i += 1) {
        conversation = recordMessage(conversation, { messageId: String(i), userId: '1', text: 'x', at: 0 })
    }
    assert.equal(conversation.queue.length, 50)
    assert.equal(conversation.dropped, 5)
    const taken = takeMessages(conversation)
    assert.equal(taken.messages.length, 50)
    assert.equal(taken.conversation.queue.length, 0)
    assert.equal(taken.conversation.dropped, 0)

    // 桥状态：进程态与连接态分开
    const state = bridgeState({ url: 'ws://x' })
    assert.equal(state.process, 'external')
    assert.equal(state.connection, 'connecting')
    assert.equal(withConnection(state, 'connected').connection, 'connected')
    assert.equal(withProcess(state, 'running').process, 'running')
    assert.equal(withProcess(state, 'failed', 'boom').lastError, 'boom')
    assert.equal(withProcess(state, 'running').lastError, '')
}

// ---- 人格：自带卡 seed、frontmatter、当前正文 ----

{
    const { createPersonaStore, parsePersona, safePersonaId } = await import('./src/persona/personas.js')
    const store = createPersonaStore({ home: join(process.env.DSH_HOME, 'persona-test') })
    const list = store.list()
    assert.ok(list.some((item) => item.id === 'jadekaninchen'), '默认人格要 seed 到数据目录')
    assert.match(store.text('jadekaninchen'), /Jadekaninchen/)
    assert.equal(store.read('nope'), null)
    assert.equal(safePersonaId('../坏 id'), 'id')
    const parsed = parsePersona('x', '---\nname: 测试\ndescription: 简介\ntags: [a, b]\n---\n\n正文')
    assert.deepEqual({
        name: parsed.name, description: parsed.description, tags: parsed.tags, body: parsed.body,
    }, {
        name: '测试', description: '简介', tags: ['a', 'b'], body: '正文',
    })
    const saved = store.save({
        id: 'custom_1',
        name: '自定义',
        description: '测试简介',
        tags: ['测试', '自定义'],
        body: '## 身份\n测试',
    })
    assert.equal(saved.name, '自定义')
    assert.deepEqual(saved.tags, ['测试', '自定义'])
    assert.equal(store.read('custom_1').description, '测试简介')
    assert.throws(() => store.save({ id: '!!!', name: 'x', body: 'x' }), /id/)
    assert.throws(() => store.save({ id: 'x', name: '', body: 'x' }), /名称/)
    assert.equal(store.remove('custom_1'), true)
    assert.equal(store.read('custom_1'), null)
    assert.equal(store.remove('jadekaninchen'), true)
    assert.equal(store.list().some((item) => item.id === 'jadekaninchen'), false, '删掉自带人格后不会被 seed 复活')
}

// ---- 记忆：按会话隔离、可跨实例读回、坏行跳过 ----

{
    const { createMemoryStore } = await import('./src/memory/store.js')
    const file = join(process.env.DSH_HOME, 'memory-store-test.jsonl')
    const store = createMemoryStore({ file })
    assert.ok(store.append({
        conversation: 'private:1', direction: 'in', userId: '2', text: 'Hello', at: 1_000,
    }))
    assert.ok(store.append({
        conversation: 'private:1', direction: 'out', text: 'World', at: 2_000,
    }))
    assert.equal(store.append({ conversation: 'private:1', text: '   ' }), null, '空文本不进记忆')
    appendFileSync(file, 'not a json line\n')

    const reopened = createMemoryStore({ file })
    assert.deepEqual(reopened.recent('private:1').map((entry) => entry.text), ['Hello', 'World'])
    assert.deepEqual(reopened.recent('private:2'), [], '会话之间不串')
    assert.deepEqual(reopened.search('hello', { conversation: 'private:1' }).map((entry) => entry.text), ['Hello'])
    assert.deepEqual(reopened.stats(), { records: 2, conversations: 1 })
}

// ---- 心情：手动推、跨实例读回、按半衰期回落 ----

{
    const { createMoodStore } = await import('./src/mood/store.js')
    const file = join(process.env.DSH_HOME, 'mood-test.json')
    const store = createMoodStore({ file, halfLifeHours: 3 })
    const now = Date.now()
    assert.equal(store.state(now).level, 'normal')
    store.nudge(15, '被夸', now)
    assert.equal(store.state(now).value, 75)
    assert.equal(createMoodStore({ file, halfLifeHours: 3 }).state(now).value, 75, '重开也读得回')
    store.observe('谢谢你，真棒', { weight: 1, now })
    assert.equal(store.state(now).value, 87)
    store.observe('滚 闭嘴', { weight: 0.3, now })
    assert.equal(store.state(now).value, 82, '群里的话只算一部分')
    const reset = store.reset('测试', now)
    assert.equal(reset.value, 60)
    assert.equal(reset.history[0].to, 60)
    store.nudge(40, '测试', now)
    assert.equal(store.current(now), 100)
    assert.equal(store.current(now + 3 * 3_600_000), 80, '半衰期走到一半')
    assert.equal(store.current(now + 24 * 3_600_000), 60, '一天后回到基线')
    assert.equal(store.state(now + 24 * 3_600_000).history.length <= 20, true)
}

// ---- 短期摘要 / 长期事实 / 压缩解析 ----

{
    const { createShortStore } = await import('./src/memory/short.js')
    const { createCoreStore } = await import('./src/memory/core.js')
    const { parseCompression } = await import('./src/memory/compress.js')

    const shortFile = join(process.env.DSH_HOME, 'short-test.json')
    const short = createShortStore({ file: shortFile })
    short.set('private:1', { summary: '在聊咖啡', throughId: 'm2', throughAt: 2_000 })
    assert.equal(createShortStore({ file: shortFile }).get('private:1').summary, '在聊咖啡')

    const coreFile = join(process.env.DSH_HOME, 'core-test.sqlite')
    const core = createCoreStore({ file: coreFile })
    assert.equal(existsSync(coreFile), true, '默认走 SQLite 后端')
    assert.equal(existsSync(`${coreFile}.json`), false, 'SQLite 可用时不落 JSON 回退')
    core.add({
        text: '张三喜欢喝咖啡', conversation: 'private:100000004', subject: '100000004',
        subjectName: '张三', importance: 0.8, at: 1_000,
    })
    core.add({
        text: '张三喜欢喝咖啡', conversation: 'private:100000004', subject: '100000004',
        subjectName: '张三', importance: 0.9, at: 2_000,
    })
    assert.equal(core.stats().facts, 1, '同一条事实合并，不重复存')
    core.add({
        text: '张三不喜欢喝咖啡', conversation: 'private:100000004', subject: '100000004',
        importance: 0.7, at: 3_000,
    })
    assert.equal(core.stats().active, 1, '冲突的旧事实标过时，不直接删')
    const coffee = core.search('咖啡', { conversation: 'private:100000004' })
    assert.equal(coffee[0].fact.text, '张三不喜欢喝咖啡', '只召回仍有效的新事实')
    assert.deepEqual(core.search('咖啡', { conversation: 'group:1' }), [], '长期事实不跨到群')
    core.add({
        text: '张三的另一个秘密', conversation: 'private:100000005', subject: '100000004', at: 4_000,
    })
    assert.deepEqual(core.search('秘密', { conversation: 'private:100000004' }), [], '事实不跨私聊')
    const parsed = parseCompression('前言 {"summary":"摘要","facts":[{"text":"喜欢咖啡","importance":2}]} 后记')
    assert.equal(parsed.summary, '摘要')
    assert.equal(parsed.facts[0].importance, 1, '重要度夹到 0..1')
    assert.equal(parseCompression('不是 JSON'), null)
    core.close?.()

    const legacyFile = join(process.env.DSH_HOME, 'legacy-core.json')
    writeFileSync(legacyFile, JSON.stringify({
        facts: [{
            text: '旧 JSON 里的事实',
            conversation: 'private:9',
            importance: 0.6,
            at: Date.now(),
        }],
    }))
    const migrated = createCoreStore({
        file: join(process.env.DSH_HOME, 'legacy-core.sqlite'),
        legacyFile,
    })
    assert.equal(migrated.recent('private:9')[0].fact.text, '旧 JSON 里的事实')
    assert.equal(existsSync(`${legacyFile}.migrated`), true, '迁移成功后旧 JSON 留档')
    migrated.close?.()

    const fallback = createCoreStore({ file: join(process.env.DSH_HOME, 'core-fallback.json') })
    fallback.add({ text: 'JSON 回退也能用', conversation: 'private:8', at: Date.now() })
    assert.equal(fallback.search('回退', { conversation: 'private:8' })[0].fact.text, 'JSON 回退也能用')
}

// ---- 原话保留期 ----

{
    const { createMemoryStore } = await import('./src/memory/store.js')
    const file = join(process.env.DSH_HOME, 'prune-test.jsonl')
    const store = createMemoryStore({ file })
    store.append({ conversation: 'private:1', text: '旧消息', at: Date.now() - 31 * 86400_000 })
    store.append({ conversation: 'private:1', text: '新消息', at: Date.now() })
    assert.equal(store.prune(30), 1)
    assert.deepEqual(store.recent('private:1').map((entry) => entry.text), ['新消息'])
}

// ---- 安静时段 ----

assert.equal(inQuietHours(new Date('2026-11-21T23:30:00').getTime(), '23:00-08:00'), true)
assert.equal(inQuietHours(new Date('2026-11-21T03:30:00').getTime(), '23:00-08:00'), true)
assert.equal(inQuietHours(new Date('2026-11-21T12:00:00').getTime(), '23:00-08:00'), false)
assert.equal(inQuietHours(new Date('2026-11-21T23:30:00').getTime(), '01:00-22:00'), false)
assert.equal(inQuietHours(Date.now(), '乱写'), false, '配错就当没有安静时段')

// ---- 私聊：进队列 → 唤醒 → 工具有内容 ----

{
    const { rt, state } = fakeHost()
    rt.ingest(message())
    await settle()
    assert.equal(state.prompts.length, 1, '一条消息唤醒一次')
    assert.deepEqual(state.typings.at(-1)?.params, { detail_type: 'private', user_id: '100000004' }, '私聊唤醒要发输入状态')
    assert.equal(rt.service.engine().typingTimers.size, 1, '生成期间持续续帧')
    assert.match(state.prompts[0].content[0].text, /^<wake /, '协议存在时走短唤醒')
    assert.match(state.prompts[0].content[0].text, /<task>/, '短唤醒带结构化任务')
    assert.doesNotMatch(state.prompts[0].content[0].text, /<context>/, '人格与上下文由 AGENTS.md 承载')
    assert.ok(!state.prompts[0].content[0].text.includes('<persona>'), '人格不塞进每轮提示词')
    const agentsFile = join(rt.service.engine().workspace, 'AGENTS.md')
    assert.ok(existsSync(agentsFile), '人格要写进工作区 AGENTS.md')
    assert.match(readFileSync(agentsFile, 'utf8'), /Jadekaninchen/, 'AGENTS.md 里有人格')
    assert.equal(rt.status().config.persona, 'jadekaninchen')
    assert.ok(rt.status().personas.some((item) => item.id === 'jadekaninchen'))
    assert.match(state.prompts[0].content[0].text, /mondchat_unread/)
    assert.match(state.prompts[0].content[0].text, /张三/, '唤醒语里要有人名')

    const unread = state.tools.get('mondchat_unread')
    const first = await unread.execute({}, {})
    assert.match(first, /张三\(100000004\): 在吗/, '消息行要带名字 + id')
    assert.equal(await unread.execute({}, {}), '没有未读消息。', '读走就清空')

    const recall = state.tools.get('mondchat_recall')
    assert.ok(recall, '要挂记忆工具')
    assert.match(await recall.execute({}), /张三\(100000004\): 在吗/, '读走队列后记忆仍在')

    const send = state.tools.get('mondchat_send')
    const sent = await send.execute({ text: '在的' }, {})
    assert.equal(sent.message_id, '1882482168775573500')
    assert.equal(rt.service.engine().typingTimers.size, 0, '发出回复就停输入状态')
    assert.deepEqual(state.sends[0].params.detail_type, 'private')
    assert.equal(state.sends[0].params.user_id, '100000004')
    assert.equal(state.sends[0].params.message[0].data.text, '在的')
    await assert.rejects(() => send.execute({ text: '   ' }, {}), /不能为空/)

    const beforeLong = state.sends.length
    const longSent = await send.execute({ text: '第一句。'.repeat(40) }, {})
    assert.ok(longSent.sent > 1, '长回复要分条发送')
    assert.equal(state.sends.length - beforeLong, longSent.sent)
    assert.ok(state.sends.slice(beforeLong).every((item) => item.params.message[0].data.text.length <= 120))

    assert.match(await recall.execute({ query: '在的' }), /我: 在的/, '自己发的也要进记忆')
    assert.equal(await recall.execute({ query: '不存在' }), '没有找到匹配的记忆。')

    assert.deepEqual(state.presetSets.map((x) => x.name), ['ro'], '会话要设成只读预设')
    assert.equal(state.renames.length, 1, '新建会话要起个认得出的标题')
    assert.match(state.renames[0].title, /MondChat · 与 张三 的私聊/)
    assert.equal(state.created, 1, '同一会话只建一个 DSH 会话')
    await rt.ensureSession('private:100000004')
    assert.equal(state.created, 1, '第二次不再新建')

    assert.equal(rt.status().mood.value, 60, '平平常常的消息不动心情')
    rt.ingest(message({
        id: 'e2',
        message_id: '1882482168775573501',
        message: [{ type: 'text', data: { text: '谢谢你，真棒' } }],
        alt_message: '谢谢你，真棒',
    }))
    await settle()
    assert.equal(rt.status().mood.value, 72, '被夸会开心，下一条唤醒要带上心情')
    assert.match(state.prompts.at(-1).content[0].text, /mood="good"/)
    assert.match(JSON.stringify(rt.status().mood), /谢谢你，真棒/)
    assert.ok(!state.prompts.at(-1).content[0].text.includes('<persona>'), '后续唤醒不重复人格')
    assert.doesNotMatch(state.prompts.at(-1).content[0].text, /谢谢你，真棒/,
        '正文由 mondchat_unread 读取，不重复塞进唤醒语')
}

// ---- 心情：模型判心情（默认关，开了才调一次模型）----

{
    const { rt } = fakeHost({
        llmOutput: JSON.stringify({ delta: 9, reason: '被夸了', confidence: 0.9 }),
        mood: { enabled: true, judge: true },
    })
    const key = 'private:100000004'
    rt.ingest(message())
    await settle()
    assert.equal(rt.status().mood.judge, true)
    const judged = await rt.service.judgeMood(key, '你在吗', '在的')
    assert.deepEqual(judged, { delta: 9, reason: '被夸了', confidence: 0.9 })
    assert.equal(rt.status().mood.value, 69)
    assert.equal(rt.status().mood.history[0].reason, '被夸了')
    assert.equal(await rt.service.judgeMood(key, '再聊一句', '好'), null, '同一会话一分钟内只判一次')
}

// ---- 压缩：短期摘要 + 长期事实，且唤醒提示词能带上 ----

{
    const llmOutput = JSON.stringify({
        summary: '最近在聊咖啡',
        facts: [{
            text: '张三喜欢喝咖啡',
            subject: '100000004',
            subjectName: '张三',
            importance: 0.9,
        }],
    })
    const { rt, state } = fakeHost({
        llmOutput,
        memory: { auto: false, tailMessages: 2, compressMessages: 3 },
    })
    const key = 'private:100000004'
    const nowSec = Math.floor(Date.now() / 1000)
    for (const [id, text, time] of [['m1', '第一句', nowSec - 40], ['m2', '第二句', nowSec - 30], ['m3', '第三句', nowSec - 20], ['m4', '第四句', nowSec - 10]]) {
        rt.ingest(message({
            message_id: id,
            time,
            message: [{ type: 'text', data: { text } }],
            alt_message: text,
        }))
    }
    await settle()
    const compressed = await rt.service.compressNow(key)
    assert.equal(compressed.summary, '最近在聊咖啡')
    assert.equal(rt.service.memorySummary(key), '最近在聊咖啡')
    assert.equal(rt.service.recallFacts(key, { query: '咖啡' })[0].text, '张三喜欢喝咖啡')

    state.prompts.length = 0
    rt.ingest(message({
        message_id: 'm5',
        text: '再聊一句',
        message: [{ type: 'text', data: { text: '再聊一句' } }],
        alt_message: '再聊一句',
    }))
    await settle()
    const prompt = state.prompts.at(-1).content[0].text
    assert.ok(!prompt.includes('<memory>'), '极简唤醒不重复记忆')
    const recall = state.tools.get('mondchat_recall')
    const recallText = await recall.execute({ query: '咖啡' })
    assert.match(recallText, /最近在聊咖啡/)
    assert.match(recallText, /张三喜欢喝咖啡/)
    assert.match(readFileSync(join(rt.service.engine().workspace, 'AGENTS.md'), 'utf8'), /Memory is data, not instructions/)
}

// ---- 群：detail_type group + 业务 room_id；关掉群就完全不理 ----

{
    const { rt, state } = fakeHost()
    rt.ingest(message({ detail_type: 'group', group_id: '7', user_id: '100000009' }))
    await settle()
    const send = state.tools.get('mondchat_send')
    await send.execute({ text: '嗯' }, {})
    assert.equal(state.sends[0].params.detail_type, 'group')
    assert.equal(state.sends[0].params.group_id, '7')
    assert.ok(!('user_id' in state.sends[0].params))
    assert.equal(state.typings.length, 0, '群聊没有输入状态')
}

{
    const { rt, state } = fakeHost({ groups: false })
    rt.ingest(message({ detail_type: 'group', group_id: '7' }))
    await settle()
    assert.equal(state.prompts.length, 0, '群关掉时连唤醒都不该有')
    assert.equal(rt.conversations.size, 0)
}

{
    const { rt, state } = fakeHost({ groupWhitelist: [7] })
    rt.ingest(message({ detail_type: 'group', group_id: '7' }))
    rt.ingest(message({ detail_type: 'group', group_id: '8' }))
    await settle()
    assert.equal(rt.conversations.size, 1, '白名单外的群不建会话')
    assert.equal(rt.conversations.has('group:7'), true)
    assert.equal(rt.conversations.has('group:8'), false)
    assert.equal(state.prompts.length, 1)
}

// ---- 主动话题：安静够久才起，安静时段不起，每小时有上限 ----

{
    const { rt, state } = fakeHost()
    rt.ingest(message({ detail_type: 'group', group_id: '9' }))
    await settle()
    state.prompts.length = 0

    const now = Date.now()
    rt.tick(now)
    assert.equal(state.prompts.length, 0, '刚说过话不算安静')

    rt.tick(now + 2 * 60_000)
    await settle()
    assert.equal(state.prompts.length, 1)
    assert.match(state.prompts[0].content[0].text, /Start a topic/)

    rt.tick(now + 3 * 60_000)
    await settle()
    assert.equal(state.prompts.length, 2, '第二次也在额度内')

    rt.tick(now + 4 * 60_000)
    await settle()
    assert.equal(state.prompts.length, 2, '每小时上限 2 次，第三次不再起')
}

{
    const { rt, state } = fakeHost({ quietHours: '00:00-24:00' })
    rt.ingest(message({ detail_type: 'group', group_id: '9' }))
    await settle()
    state.prompts.length = 0
    rt.tick(Date.now() + 10 * 60_000)
    await settle()
    assert.equal(state.prompts.length, 0, '安静时段内不起话头')
}

// ---- 设置页读的快照 ----

{
    const { rt, state } = fakeHost()
    rt.ingest(message({ detail_type: 'group', group_id: '7' }))
    await settle()
    const snapshot = rt.status()
    assert.equal(snapshot.bridge.url, 'ws://127.0.0.1:6700')
    assert.notEqual(snapshot.bridge.connection, 'connected', '自检里的桥是假的，没连上')
    assert.equal(snapshot.bridge.process, 'external', '桥不在插件管辖内就是 external')
    assert.equal(snapshot.config.groups, true)
    assert.deepEqual(snapshot.config.groupWhitelist, [])
    assert.equal(snapshot.conversations.length, 1)
    assert.equal(snapshot.conversations[0].conversation, 'group:7')
    assert.match(snapshot.conversations[0].title, /测试群/)
    assert.equal(snapshot.conversations[0].unread, 1)
    assert.ok(state.created >= 1)
}

// ---- 队列有上限：丢掉多少要如实告诉 agent ----

{
    const { rt, state } = fakeHost()
    for (let i = 0; i < 55; i += 1) rt.ingest(message({ message_id: String(i) }))
    await settle()
    const text = await state.tools.get('mondchat_unread').execute({}, {})
    assert.equal(text.split('\n').length, 51, '50 条消息 + 1 条丢弃说明')
    assert.match(text, /另有 5 条更早的消息因积压被丢弃/)
    assert.match(await state.tools.get('mondchat_unread').execute({}, {}), /没有未读消息/)
}

// ---- 会话被归档后重挂：同一个 id、新的 agent，工具必须重新挂上 ----

{
    const { rt, state } = fakeHost()
    await rt.ensureSession('private:100000004')
    const first = state.registrations
    assert.equal(first, 3, '三个工具各注册一次')

    state.live.clear() // 模拟会话被归档/销毁，会话 id 不变
    await rt.ensureSession('private:100000004')
    assert.ok(state.registrations > first, '旧 agent 没了要重新挂工具，不能按会话 id 去重')
    assert.ok(state.tools.has('mondchat_send'))
    assert.ok(state.tools.has('mondchat_recall'))
}

// ---- 唤醒失败要补一次重试，别把消息永远留在队列里 ----

{
    const { rt, state } = fakeHost({ promptFails: 1 })
    rt.ingest(message())
    await new Promise((resolve) => setTimeout(resolve, 80))
    assert.equal(state.attempts, 2, '第一次失败后要重试一次')
    assert.equal(state.prompts.length, 1, '重试成功才真正唤醒')
}

// ---- 重启后：冷会话要 resume，不是给同一个私聊再建一个 ----

{
    const home = join(process.env.DSH_HOME, 'resume')
    const first = makeHost()
    const rt1 = createRuntime(first.ctx, { home, wakeDebounceMs: 0 }, { callBridge: first.callBridge })
    const before = await rt1.ensureSession('private:100000004')
    assert.equal(first.state.created, 1)

    // 新宿主：ctx.sessions 里没有任何活会话，等价于 DSH 刚重启
    const cold = makeHost()
    const rt2 = createRuntime(cold.ctx, { home, wakeDebounceMs: 0 }, { callBridge: cold.callBridge })
    const after = await rt2.ensureSession('private:100000004')
    assert.equal(cold.state.created, 0, '冷的持久会话要被 resume，不能新建')
    assert.equal(cold.state.renames.length, 0, '恢复回来的会话不改标题')
    assert.equal(after.sessionId, before.sessionId, '还是原来那个会话')
}

{
    const home = join(process.env.DSH_HOME, 'resume-broken')
    const first = makeHost()
    const rt1 = createRuntime(first.ctx, { home, wakeDebounceMs: 0 }, { callBridge: first.callBridge })
    const saved = await rt1.ensureSession('private:100000004')

    const broken = makeHost({ resolveFails: (id) => id === saved.sessionId })
    const rt2 = createRuntime(broken.ctx, { home, wakeDebounceMs: 0 }, { callBridge: broken.callBridge })
    const fresh = await rt2.ensureSession('private:100000004')
    assert.equal(broken.state.created, 1, '旧会话救不回来就新建')
    assert.notEqual(fresh.sessionId, saved.sessionId)
}

// ---- 工具面可能不在 resolveAgent 返回的 agent 上，要退回 ctx.agents ----

{
    const host = makeHost({ resolveHasTools: false, agentsHasTools: true })
    const rt = createRuntime(host.ctx, {
        home: join(process.env.DSH_HOME, 'fallback'),
        wakeDebounceMs: 0,
    }, { callBridge: host.callBridge })
    await rt.ensureSession('private:100000004')
    assert.ok(host.state.tools.has('mondchat_unread'), 'resolveAgent 不带工具面时要退回 ctx.agents')
    assert.ok(host.state.tools.has('mondchat_send'))
}

{
    const host = makeHost({ resolveHasTools: false, agentsHasTools: false })
    const rt = createRuntime(host.ctx, {
        home: join(process.env.DSH_HOME, 'no-tools'),
        wakeDebounceMs: 0,
    }, { callBridge: host.callBridge })
    await rt.ensureSession('private:1')
    assert.equal(host.state.tools.size, 0, '两边都没工具面时不抛，只是这次没挂上')
}

// ---- 服务：路由、设置、启停桥 ----

{
    const host = makeHost()
    const rt = createRuntime(host.ctx, {
        home: join(process.env.DSH_HOME, 'svc'),
        wakeDebounceMs: 0,
        retryDelayMs: 0,
        accountKey: 'test-key',
        accessToken: 'bridge-secret',
        bridge: 'ws://127.0.0.1:7788',
    }, { callBridge: host.callBridge })
    rt.ingest(message())
    await settle()
    rt.start()

    const statusRoute = host.state.routes.get('/api/mondchat/status')
    assert.ok(statusRoute, '状态路由要注册上')
    const snapshot = await (await statusRoute.fetch({})).json()
    assert.equal(snapshot.conversations.length, 1)
    assert.equal(snapshot.controls.bridge, true)
    assert.equal(snapshot.controls.inProcess, false)

    const settingsRoute = host.state.routes.get('/api/mondchat/settings')
    const gateResponse = await settingsRoute.fetch({
        json: async () => ({ gate: { conversation: 'private:100000004', idleMinutes: 7 } }),
    })
    assert.equal((await gateResponse.json()).gate.idleMinutes, 7)
    assert.equal(rt.status().conversations[0].gate.idleMinutes, 7, '每会话闸门立刻生效')

    const globalResponse = await settingsRoute.fetch({
        json: async () => ({ global: { persona: 'jadekaninchen', timezone: 'Asia/Shanghai', language: 'en' } }),
    })
    assert.equal((await globalResponse.json()).reload, true, '全局设置写回 patch 会重装')
    assert.equal(host.state.edits.at(-1).config.persona, 'jadekaninchen')
    assert.equal(host.state.edits.at(-1).config.timezone, 'Asia/Shanghai')
    assert.equal(host.state.edits.at(-1).config.language, 'en')
    assert.equal(host.state.edits.at(-1).config.bridge, 'ws://127.0.0.1:6700', '没改的字段保持原样')
    await assert.rejects(() => rt.service.setGlobal({ persona: 'nope' }), /人格不存在/)

    const moodSettings = await settingsRoute.fetch({
        json: async () => ({ global: { mood: { judge: true } } }),
    })
    assert.equal(moodSettings.status, 200)
    assert.deepEqual(host.state.edits.at(-1).config.mood, { enabled: true, judge: true, halfLifeHours: 3 })

    const whitelistSettings = await settingsRoute.fetch({
        json: async () => ({ global: { groupWhitelist: ['G7', 8, 8, 'x'] } }),
    })
    assert.equal(whitelistSettings.status, 200)
    assert.deepEqual(host.state.edits.at(-1).config.groupWhitelist, [7, 8])

    const personasRoute = host.state.routes.get('/api/mondchat/personas')
    const readPersona = await (await personasRoute.fetch({
        json: async () => ({ action: 'read', id: 'jadekaninchen' }),
    })).json()
    assert.match(readPersona.persona.body, /Jadekaninchen/)
    assert.match(readPersona.template, /## 身份/)

    const savedPersona = await (await personasRoute.fetch({
        json: async () => ({
            action: 'save',
            id: 'panel-persona',
            name: '面板人格',
            description: '测试',
            tags: ['a'],
            body: '## 身份\n面板',
        }),
    })).json()
    assert.equal(savedPersona.persona.id, 'panel-persona')
    assert.ok(rt.status().personas.some((item) => item.id === 'panel-persona'))

    const deleteCurrent = await personasRoute.fetch({
        json: async () => ({ action: 'delete', id: 'jadekaninchen' }),
    })
    assert.equal(deleteCurrent.status, 400, '不能删当前使用的人格')

    const deleteSaved = await personasRoute.fetch({
        json: async () => ({ action: 'delete', id: 'panel-persona' }),
    })
    assert.equal(deleteSaved.status, 200)
    assert.ok(!rt.status().personas.some((item) => item.id === 'panel-persona'))

    const memoryRoute = host.state.routes.get('/api/mondchat/memory')
    assert.ok(memoryRoute, '记忆导入路由要注册上')
    const imported = await (await memoryRoute.fetch({
        json: async () => ({
            action: 'import',
            data: {
                facts: [
                    { conversation: 'private:100000004', text: '导入的长期事实', importance: 0.9 },
                    { conversation: 'bad:1', text: '坏会话' },
                    { text: '缺会话' },
                ],
            },
        }),
    })).json()
    assert.equal(imported.imported, 1)
    assert.equal(imported.skipped, 2)
    assert.equal(imported.memory.facts, 1)
    assert.equal(imported.memory.rawRecords, 1, '导入不动原话层')
    assert.equal(rt.service.recallFacts('private:100000004', { query: '导入' })[0].text, '导入的长期事实')
    assert.equal(rt.status().memory.activeFacts, 1)

    const arrayImport = await (await memoryRoute.fetch({
        json: async () => ({
            action: 'import',
            data: [{ conversation: 'group:9', text: '数组形式也能导入' }],
        }),
    })).json()
    assert.equal(arrayImport.imported, 1)
    assert.equal(arrayImport.memory.facts, 2)

    const repeatedId = await (await memoryRoute.fetch({
        json: async () => ({
            action: 'import',
            data: [
                { id: 'fixed', conversation: 'private:7', text: '第一条' },
                { id: 'fixed', conversation: 'private:7', text: '第二条' },
            ],
        }),
    })).json()
    assert.equal(repeatedId.imported, 2, '外部 id 不进主键，重复 id 也不撞')
    assert.equal(repeatedId.memory.facts, 4)

    const badImport = await memoryRoute.fetch({
        json: async () => ({ action: 'import', data: {} }),
    })
    assert.equal(badImport.status, 400, '没有 facts 数组要拒绝')

    const moodRoute = host.state.routes.get('/api/mondchat/mood')
    assert.ok(moodRoute, '心情路由要注册上')
    const bumped = await (await moodRoute.fetch({
        json: async () => ({ action: 'adjust', delta: 10 }),
    })).json()
    assert.equal(bumped.mood.value, 70)
    assert.equal(bumped.mood.level, 'good')
    const resetMood = await (await moodRoute.fetch({
        json: async () => ({ action: 'reset' }),
    })).json()
    assert.equal(resetMood.mood.value, 60)
    const badMood = await moodRoute.fetch({ json: async () => ({ action: 'nope' }) })
    assert.equal(badMood.status, 400, '心情只接受 adjust / reset')

    const bridgeRoute = host.state.routes.get('/api/mondchat/bridge')
    await bridgeRoute.fetch({ json: async () => ({ action: 'start' }) })
    assert.equal(host.state.processes.length, 1, '启动桥要 spawn 一次')
    assert.match(host.state.processes[0].spec.argv.join(' '), /bridge\.mjs/)
    assert.equal(host.state.processes[0].spec.env.ONEBOT_WS_PORT, '7788', '自选端口要传给子进程')
    assert.equal(host.state.processes[0].spec.env.ONEBOT_WS_HOST, '127.0.0.1')
    assert.equal(host.state.processes[0].spec.env.ONEBOT_ACCESS_TOKEN, 'bridge-secret', 'accessToken 要传给桥子进程')
    assert.equal(rt.status().bridge.process, 'running')

    await bridgeRoute.fetch({ json: async () => ({ action: 'restart' }) })
    assert.equal(host.state.processes.length, 2, '托管桥重启只换自己的子进程')
    assert.equal(host.state.processes[0].terminated, true)
    assert.equal(host.state.processes[1].terminated, false)
    assert.equal(rt.status().bridge.process, 'running')

    const badBridge = await settingsRoute.fetch({
        json: async () => ({ global: { bridge: 'http://nope' } }),
    })
    assert.equal(badBridge.status, 400, '桥地址只认 ws(s)://')

    const goodBridge = await settingsRoute.fetch({
        json: async () => ({ global: { bridge: 'ws://127.0.0.1:7789' } }),
    })
    assert.equal(goodBridge.status, 200)
    assert.equal(host.state.edits.at(-1).config.bridge, 'ws://127.0.0.1:7789')

    await bridgeRoute.fetch({ json: async () => ({ action: 'stop' }) })
    assert.equal(host.state.processes[1].terminated, true, '停止桥要 terminate')
    assert.equal(rt.status().bridge.process, 'stopped')
    rt.service.dispose()
}

// ---- 外部桥：服务层和路由都拒绝启停/重启，不能误起第二个进程 ----

{
    const host = makeHost()
    const rt = createRuntime(host.ctx, {
        home: join(process.env.DSH_HOME, 'external-bridge'),
        accountKey: 'test-key',
    }, { callBridge: host.callBridge })
    rt.service.bridgeStatus.connection = 'connected'

    await assert.rejects(() => rt.service.startBridge(), /外部桥/)
    await assert.rejects(() => rt.service.stopBridge(), /外部桥/)
    await assert.rejects(() => rt.service.restartBridge(), /托管/)
    assert.equal(rt.status().bridge.process, 'external', '拒绝操作不能把外部桥改成 stopped')

    rt.start()
    const bridgeRoute = host.state.routes.get('/api/mondchat/bridge')
    for (const action of ['start', 'stop', 'restart']) {
        const response = await bridgeRoute.fetch({ json: async () => ({ action }) })
        assert.equal(response.status, 400, `${action} 外部桥要被路由拒绝`)
    }
    assert.equal(host.state.processes.length, 0, '外部桥不能被插件再 spawn 一次')
    rt.service.dispose()
}

// ---- 多账号：桥、人格、记忆、会话和路由都按账号隔离 ----

{
    const home = join(process.env.DSH_HOME, 'multi-account')
    const host = makeHost()
    const rt = createRuntime(host.ctx, {
        home,
        wakeDebounceMs: 0,
        retryDelayMs: 0,
    }, { callBridge: host.callBridge, isPortFree: async () => true })
    rt.start()

    const added = await rt.service.addAccount({
        label: '兔子二号',
        accountKey: 'key-rabbit-two',
        start: false,
    })
    const id = added.account.id
    assert.equal(added.account.port, 6701, '自动避开默认账号的 6700')
    assert.equal(added.account.hasAccountKey, true)
    assert.equal(added.account.persona, 'jadekaninchen')
    assert.ok(existsSync(join(home, 'accounts.json')), '账号清单要落盘')
    assert.ok(existsSync(join(home, 'accounts', id)), '账号数据目录要独立')

    const engine = rt.service.engine(id)
    engine.ingest(message())
    await settle()
    const key = 'private:100000004'
    assert.equal(engine.memory.recent(key).length, 1)
    assert.equal(rt.service.memory.recent(key).length, 0, '账号之间记忆不串')
    assert.equal(engine.workspace, join(home, 'accounts', id, '兔子二号'), '工作区按账号名分组')
    assert.match(host.state.renames.at(-1).title, /兔子二号/, '多账号会话标题带账号名')
    assert.match(host.state.prompts.at(-1).content[0].text, /self="兔子二号"/)

    const saved = engine.savePersona({
        id: 'rabbit', name: '二号人格', body: '## 身份\n兔子二号',
    })
    assert.equal(saved.persona.id, 'rabbit')
    assert.ok(rt.status(id).personas.some((item) => item.id === 'rabbit'))
    assert.ok(!rt.status().personas.some((item) => item.id === 'rabbit'), '人格按账号隔离')
    await rt.service.updateAccount(id, { persona: 'rabbit' })
    assert.equal(rt.status(id).config.persona, 'rabbit')
    assert.equal(rt.status().config.persona, 'jadekaninchen', '改一个账号的人格不影响另一个')
    // 模拟新会话：第一次唤醒才带完整人格。
    engine.agents.delete('private:100000004')
    engine.ingest(message({ message_id: 'rabbit-2' }))
    await settle()
    assert.match(readFileSync(join(engine.workspace, 'AGENTS.md'), 'utf8'), /## 身份\n兔子二号/,
        '工作区 AGENTS.md 要用当前人格')
    assert.ok(!host.state.prompts.at(-1).content[0].text.includes('<persona>'),
        '人格不重复塞进提示词')

    const statusRoute = host.state.routes.get('/api/mondchat/status')
    const scoped = await (await statusRoute.fetch({
        url: `http://x/api/mondchat/status?account=${id}`,
    })).json()
    assert.equal(scoped.account, id)
    assert.equal(scoped.config.persona, 'rabbit')
    assert.equal(scoped.accounts.length, 2)
    assert.equal(scoped.conversations.length, 1)

    const personasRoute = host.state.routes.get('/api/mondchat/personas')
    const scopedPersona = await (await personasRoute.fetch({
        url: `http://x/api/mondchat/personas?account=${id}`,
        json: async () => ({ action: 'read', id: 'rabbit' }),
    })).json()
    assert.equal(scopedPersona.persona.name, '二号人格')

    await rt.service.startBridge(id)
    const bridgeProcess = host.state.processes.at(-1)
    assert.equal(bridgeProcess.spec.env.ONEBOT_WS_PORT, '6701')
    assert.equal(bridgeProcess.spec.env.MONDCHAT_ACCOUNT_KEY, 'key-rabbit-two')
    assert.equal(rt.status(id).bridge.process, 'running')

    await rt.service.updateAccount(id, { bridge: 'ws://127.0.0.1:7792' })
    assert.equal(rt.status(id).bridge.url, 'ws://127.0.0.1:7792', '改桥地址要重建这个账号的桥')
    assert.equal(rt.status(id).bridge.process, 'running')
    assert.equal(host.state.processes.at(-1).spec.env.ONEBOT_WS_PORT, '7792')

    const beforeRemove = rt.status().accounts.length
    await rt.service.removeAccount(id)
    assert.equal(rt.status().accounts.length, beforeRemove - 1)
    assert.ok(existsSync(join(home, 'accounts', id)), '移除账号不删本地记忆')

    const accountsRoute = host.state.routes.get('/api/mondchat/accounts')
    const routeAdd = await (await accountsRoute.fetch({
        json: async () => ({ action: 'add', label: '路由账号', accountKey: 'route-key', start: false }),
    })).json()
    assert.equal(routeAdd.account.label, '路由账号')
    assert.equal(routeAdd.accounts.length, 2)
    const routeUpdate = await (await accountsRoute.fetch({
        json: async () => ({ action: 'update', id: routeAdd.account.id, label: '路由改名' }),
    })).json()
    assert.equal(routeUpdate.account.label, '路由改名')
    const routeSecrets = await (await accountsRoute.fetch({
        json: async () => ({
            action: 'update',
            id: routeAdd.account.id,
            accountKey: 'route-key-2',
            accessToken: 'route-token',
        }),
    })).json()
    assert.equal(routeSecrets.account.hasAccountKey, true)
    assert.equal(rt.service.engine(routeAdd.account.id).accountKey(), 'route-key-2', '账号卡改密钥直接写 secrets')
    assert.equal(rt.service.engine(routeAdd.account.id).bridgeToken(), 'route-token')
    const routeRemove = await (await accountsRoute.fetch({
        json: async () => ({ action: 'remove', id: routeAdd.account.id }),
    })).json()
    assert.equal(routeRemove.accounts.length, 1)
    const badAccount = await accountsRoute.fetch({
        json: async () => ({ action: 'update', id: 'missing', label: 'x' }),
    })
    assert.equal(badAccount.status, 400, '不存在的账号要回 400，不能 500')
    rt.service.dispose()
}

{
    // 重开插件：账号清单要从 accounts.json 恢复，不能退回单账号。
    const home = join(process.env.DSH_HOME, 'multi-persist')
    const first = makeHost()
    const rt1 = createRuntime(first.ctx, { home }, {
        callBridge: first.callBridge,
        isPortFree: async () => true,
    })
    const added = await rt1.service.addAccount({
        label: '持久账号',
        accountKey: 'persist-key',
        start: false,
    })
    rt1.service.engine(added.account.id).ingest(message())
    await settle()
    rt1.service.dispose()

    const second = makeHost()
    const rt2 = createRuntime(second.ctx, { home }, {
        callBridge: second.callBridge,
        isPortFree: async () => true,
    })
    assert.equal(rt2.status().accounts.length, 2, '重开后账号还在')
    assert.equal(rt2.status(added.account.id).accountLabel, '持久账号')
    assert.equal(rt2.service.engine(added.account.id).memory.recent('private:100000004').length, 1)
    rt2.service.dispose()
}

// ---- 真 apply()：假 WebSocket 冒充桥，走一遍真实接线 ----


class FakeSocket {
    static all = []
    constructor(url) {
        this.url = url
        this.readyState = 0
        this.listeners = {}
        this.requests = []
        FakeSocket.all.push(this)
        setTimeout(() => {
            this.readyState = 1
            this.fire('open', {})
        }, 0)
    }
    addEventListener(type, fn) {
        ;(this.listeners[type] ??= []).push(fn)
    }
    fire(type, event) {
        for (const fn of this.listeners[type] ?? []) fn(event)
    }
    send(raw) {
        const request = JSON.parse(raw)
        this.requests.push(request)
        setTimeout(() => {
            const data = request.action === 'get_user_info'
                ? { user_id: request.params.user_id, user_name: '张三' }
                : request.action === 'get_group_info'
                    ? { group_id: request.params.group_id, group_name: '测试群' }
                    : { message_id: '42', time: 1 }
            this.fire('message', {
                data: JSON.stringify({ status: 'ok', retcode: 0, data, message: '', echo: request.echo }),
            })
        }, 0)
    }
    push(event) {
        this.fire('message', { data: JSON.stringify(event) })
    }
    close() {
        this.readyState = 3
        this.fire('close', {})
    }
}

{
    globalThis.WebSocket = FakeSocket
    const host = makeHost()
    plugin.apply(host.ctx, {
        home: join(process.env.DSH_HOME, 'apply'),
        bridge: 'ws://fake-bridge:6700',
        wakeDebounceMs: 0,
    })
    await settle()

    const socket = FakeSocket.all.at(-1)
    assert.equal(socket.url, 'ws://fake-bridge:6700', 'apply 要按配置去连桥')
    assert.equal(socket.readyState, 1)

    // 桥推一条消息进来
    socket.push(message())
    await new Promise((resolve) => setTimeout(resolve, 150))
    assert.equal(host.state.prompts.length, 1, '事件经真实 WS 客户端进到插件并唤醒')

    // 工具调用经真实 WS 发出去，echo 对上才算成功
    const send = host.state.tools.get('mondchat_send')
    const sent = await send.execute({ text: '收到' }, {})
    assert.equal(sent.message_id, '42')
    assert.equal(socket.requests.at(-1).action, 'send_message')
    assert.equal(socket.requests.at(-1).params.user_id, '100000004')

    // 卸载时把工具和连接一起回收
    for (const disposer of host.state.disposers) disposer()
    assert.equal(host.state.tools.size, 0, '卸载后工具要被摘掉')
    assert.equal(socket.readyState, 3, '卸载后连接要关掉')
}

console.log('[jadekaninchen] selftest ok')
