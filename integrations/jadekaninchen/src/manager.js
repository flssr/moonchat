// 多账号外壳：一个 Jadekaninchen 可以同时管多个 MondChat agent 账号。
// 每个账号是一个独立的 MondChatService：自己的桥、端口、人格、记忆、心情和 state.json。
// 账号清单在 $DSH_HOME/mondchat/accounts.json；密钥仍只落在各自账号目录的 secrets.json。
import { randomUUID } from 'node:crypto'
import {
    existsSync,
    mkdirSync,
    readFileSync,
    renameSync,
    writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'

import { createLogger } from './log.js'
import { safePersonaId } from './persona/personas.js'
import { MondChatService } from './service.js'

const REGISTRY_VERSION = 1
const PORT_BASE = 6700
const PORT_LIMIT = 6800
const AUTO_START_DELAY_MS = 1_500
const ID_SHAPE = /^[a-zA-Z0-9_-]{1,40}$/

const cleanLabel = (value) => String(value ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 40)

/** 账号工作区目录名：DSH 侧栏按目录名分组，用账号名比都叫 Jadekaninchen 更好认。 */
const workspaceName = (value) => String(value ?? '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 40) || 'Jadekaninchen'

function normalizeBridge(value) {
    const url = String(value ?? '').trim()
    if (!/^wss?:\/\//i.test(url)) throw new Error('桥地址必须以 ws:// 或 wss:// 开头')
    try {
        new URL(url)
    } catch {
        throw new Error(`桥地址解析不了：${url}`)
    }
    return url
}

function portFree(host, port) {
    return new Promise((resolve) => {
        const server = createServer()
        server.once('error', () => resolve(false))
        server.listen({ host, port, exclusive: true }, () => {
            server.close(() => resolve(true))
        })
    })
}

export class JadekaninchenManager {
    constructor({ ctx, config = {}, deps = {} }) {
        this.ctx = ctx
        this.config = config
        this.deps = deps
        const dshHome = process.env.DSH_HOME ?? join(process.env.USERPROFILE ?? '.', '.dsh')
        this.home = config.home ?? join(dshHome, 'mondchat')
        mkdirSync(this.home, { recursive: true })
        this.logger = deps.logger ?? createLogger(this.home)
        // 单账号旧安装没有 accounts.json：继续用根目录，行为与旧版完全一致。
        this.registryPath = join(this.home, 'accounts.json')
        this.accounts = new Map()
        this.managed = false
        this.started = false
        this.stopped = false
        this.autoStartTimers = []
        this.loadAccounts()
    }

    // ---- 账号清单 ----

    loadAccounts() {
        const saved = this.readRegistry()
        if (!saved) {
            const entry = this.buildAccount(this.legacyEntry())
            this.accounts.set(entry.id, entry)
            return
        }
        this.managed = true
        for (const [index, raw] of saved.entries()) {
            const entry = this.normalizeEntry(raw, index)
            if (!entry) continue
            try {
                this.accounts.set(entry.id, this.buildAccount(entry))
            } catch (error) {
                this.logger.error(`账号 ${entry.id} 加载失败：`, error.message)
            }
        }
        // 清单坏了或全被跳过时退回旧单账号，至少插件还能用。
        if (this.accounts.size === 0) {
            this.managed = false
            const entry = this.buildAccount(this.legacyEntry())
            this.accounts.set(entry.id, entry)
        }
    }

    readRegistry() {
        if (!existsSync(this.registryPath)) return null
        try {
            const data = JSON.parse(readFileSync(this.registryPath, 'utf8'))
            if (!Array.isArray(data?.accounts)) return null
            return data.accounts
        } catch (error) {
            this.logger.error(`读取 ${this.registryPath} 失败：`, error.message)
            return null
        }
    }

    saveRegistry() {
        const accounts = [...this.accounts.values()].map((entry) => ({
            id: entry.id,
            label: entry.label,
            bridge: entry.service.bridgeStatus.url,
            persona: entry.service.global.persona,
            workspace: entry.legacy === true ? '' : entry.workspace,
            legacy: entry.legacy === true,
            autoStart: entry.autoStart !== false,
            createdAt: entry.createdAt || Date.now(),
        }))
        const temp = `${this.registryPath}.tmp`
        writeFileSync(temp, JSON.stringify({ version: REGISTRY_VERSION, accounts }, null, 2))
        renameSync(temp, this.registryPath)
        this.managed = true
    }

    legacyEntry() {
        return {
            id: 'default',
            label: cleanLabel(this.config.accountLabel) || '默认账号',
            bridge: this.config.bridge ?? `ws://127.0.0.1:${PORT_BASE}`,
            persona: this.config.persona ?? 'jadekaninchen',
            legacy: true,
            // 旧账号不自动起桥：保持“桥由用户或面板手动启动”的原行为。
            autoStart: this.config.autoStartBridge === true,
            createdAt: Date.now(),
        }
    }

    normalizeEntry(raw, index) {
        const legacy = raw?.legacy === true
        const id = ID_SHAPE.test(String(raw?.id ?? '')) ? String(raw.id) : (legacy ? 'default' : `acct-${index + 1}`)
        if (this.accounts.has(id)) return null
        return {
            id,
            label: cleanLabel(raw?.label) || (legacy ? '默认账号' : `账号 ${index + 1}`),
            bridge: normalizeBridge(raw?.bridge ?? `ws://127.0.0.1:${PORT_BASE + index}`),
            persona: safePersonaId(raw?.persona) || 'jadekaninchen',
            workspace: legacy ? '' : workspaceName(raw?.workspace || raw?.label || `账号 ${index + 1}`),
            legacy,
            autoStart: raw?.autoStart !== false,
            createdAt: Number(raw?.createdAt) || Date.now(),
        }
    }

    /**
     * 每个账号有独立的 home；legacy 账号继续用根目录，避免旧数据搬家。
     * 新账号的错误记忆文件路径必须清空，否则会继承旧版的绝对路径而串账。
     */
    buildAccount(entry) {
        const legacy = entry.legacy === true
        const accountHome = legacy ? this.home : join(this.home, 'accounts', entry.id)
        mkdirSync(accountHome, { recursive: true })
        const base = this.config
        const service = new MondChatService({
            ctx: this.ctx,
            config: {
                ...base,
                home: accountHome,
                bridge: entry.bridge,
                persona: entry.persona,
                accountId: entry.id,
                accountLabel: legacy ? '' : entry.label,
                accountKey: legacy ? base.accountKey : undefined,
                accountKeyFile: legacy ? base.accountKeyFile : join(accountHome, '.mondchat.key'),
                accessToken: legacy ? base.accessToken : '',
                workspace: legacy ? base.workspace : join(accountHome, entry.workspace || workspaceName(entry.label)),
                memoryFile: legacy ? base.memoryFile : undefined,
                shortMemoryFile: legacy ? base.shortMemoryFile : undefined,
                coreDatabaseFile: legacy ? base.coreDatabaseFile : undefined,
                coreMemoryFile: legacy ? base.coreMemoryFile : undefined,
                moodFile: legacy ? base.moodFile : undefined,
            },
            deps: { ...this.deps, logger: this.logger },
        })
        // 清单里的人格文件被删掉时退回该账号可用的第一个人格。
        if (!service.personas.read(entry.persona)) {
            entry.persona = service.personas.list()[0]?.id ?? 'jadekaninchen'
            service.global.persona = entry.persona
        }
        return { ...entry, legacy, home: accountHome, service }
    }

    uniqueId(preferred) {
        const safe = ID_SHAPE.test(String(preferred ?? '')) ? String(preferred) : ''
        let id = safe || `acct-${randomUUID().slice(0, 8)}`
        while (this.accounts.has(id)) id = `acct-${randomUUID().slice(0, 8)}`
        return id
    }

    entry(id) {
        const key = String(id ?? '').trim()
        if (!key) return this.primary()
        const found = this.accounts.get(key)
        if (!found) throw new Error(`账号不存在：${key}`)
        return found
    }

    engine(id) {
        return this.entry(id).service
    }

    primary() {
        const first = this.accounts.values().next().value
        if (!first) throw new Error('还没有任何账号')
        return first
    }

    primaryId() {
        return this.primary().id
    }

    accountSummary(entry) {
        const service = entry.service
        const conversations = [...service.conversations.values()]
        return {
            id: entry.id,
            label: entry.label,
            legacy: entry.legacy === true,
            home: entry.home,
            workspace: service.workspace,
            bridge: service.bridgeStatus,
            port: service.bridgePort,
            persona: service.global.persona,
            personaName: service.personaName(),
            hasAccountKey: Boolean(service.accountKey()),
            hasAccessToken: Boolean(service.bridgeToken()),
            unread: conversations.reduce((sum, item) => sum + item.queue.length, 0),
            conversations: conversations.length,
            canManageBridge: service.canManageBridge(),
            autoStart: entry.autoStart !== false,
        }
    }

    listAccounts() {
        return [...this.accounts.values()].map((entry) => this.accountSummary(entry))
    }

    // ---- 生命周期 ----

    start() {
        this.started = true
        for (const entry of this.accounts.values()) entry.service.start()
        if (this.config.autoStartBridge === false) return this
        for (const entry of this.accounts.values()) {
            if (entry.autoStart === false) continue
            if (entry.legacy && this.config.autoStartBridge !== true) continue
            if (!entry.service.accountKey() || !entry.service.canManageBridge()) continue
            const timer = setTimeout(() => {
                if (this.stopped) return
                if (this.accounts.get(entry.id) !== entry) return
                if (entry.service.bridgeStatus.connection === 'connected') return
                entry.service.startBridge().catch((error) => {
                    this.logger.error(`自动启动 ${entry.label} 的桥失败：`, error.message)
                })
            }, AUTO_START_DELAY_MS)
            timer.unref?.()
            this.autoStartTimers.push(timer)
        }
        return this
    }

    dispose() {
        this.stopped = true
        for (const timer of this.autoStartTimers) clearTimeout(timer)
        this.autoStartTimers.length = 0
        for (const entry of this.accounts.values()) entry.service.dispose()
        this.accounts.clear()
    }

    // ---- 账号操作 ----

    async addAccount(input = {}) {
        const label = cleanLabel(input.label) || `账号 ${this.accounts.size + 1}`
        const id = this.uniqueId(input.id)
        const bridge = input.bridge
            ? normalizeBridge(input.bridge)
            : `ws://127.0.0.1:${await this.pickPort()}`
        const persona = safePersonaId(input.persona) || 'jadekaninchen'
        const entry = {
            id,
            label,
            bridge,
            persona,
            workspace: workspaceName(label),
            legacy: false,
            autoStart: input.autoStart !== false,
            createdAt: Date.now(),
        }
        const built = this.buildAccount(entry)
        // 人格清单按账号目录 seed；指定的 id 不存在就退回默认，不把坏值写进清单。
        built.persona = built.service.personas.read(persona) ? persona : 'jadekaninchen'
        built.service.global.persona = built.persona
        if (input.accountKey !== undefined) built.service.setSecrets({ accountKey: input.accountKey })
        if (input.accessToken !== undefined) built.service.setSecrets({ accessToken: input.accessToken })
        this.accounts.set(id, built)
        this.saveRegistry()
        if (this.started) built.service.start()

        let startError = ''
        if (input.start !== false
            && this.config.autoStartBridge !== false
            && built.service.accountKey()
            && built.service.canManageBridge()) {
            try {
                await built.service.startBridge()
            } catch (error) {
                startError = error.message
                this.logger.error(`启动新账号 ${label} 的桥失败：`, error.message)
            }
        }
        return { account: this.accountSummary(built), startError }
    }

    async updateAccount(id, patch = {}) {
        let entry = this.entry(id)
        const next = {}
        // 先校验会抛错的字段，避免改名成功、人格失败后留下半截内存状态。
        const nextBridge = patch.bridge !== undefined ? normalizeBridge(patch.bridge) : null
        if (patch.persona !== undefined) {
            const safe = safePersonaId(patch.persona)
            if (!safe || !entry.service.personas.read(safe)) throw new Error('人格不存在')
        }
        if (patch.label !== undefined) {
            const label = cleanLabel(patch.label)
            if (!label) throw new Error('账号名称不能为空')
            entry.label = label
            // 已经在跑的账号也要立刻用新名字拼提示词；旧会话标题不会自动改。
            if (!entry.legacy) entry.service.accountLabel = label
            next.label = label
        }
        if (patch.persona !== undefined) {
            const persona = entry.service.setPersona(patch.persona)
            entry.persona = persona.id
            next.persona = persona.id
        }
        if (patch.accountKey !== undefined) {
            entry.service.setSecrets({ accountKey: patch.accountKey })
            next.hasAccountKey = Boolean(entry.service.accountKey())
        }
        if (patch.accessToken !== undefined) {
            entry.service.setSecrets({ accessToken: patch.accessToken })
            next.hasAccessToken = Boolean(entry.service.bridgeToken())
        }
        if (patch.autoStart !== undefined) {
            entry.autoStart = Boolean(patch.autoStart)
            next.autoStart = entry.autoStart
        }
        if (nextBridge !== null) {
            const bridge = nextBridge
            if (bridge !== entry.service.bridgeStatus.url) {
                const wasRunning = entry.service.bridgeStatus.process === 'running'
                entry.bridge = bridge
                if (wasRunning) await entry.service.stopBridge().catch(() => {})
                entry.service.dispose()
                entry = this.buildAccount(entry)
                this.accounts.set(entry.id, entry)
                if (this.started) entry.service.start()
                if (wasRunning && entry.service.accountKey() && entry.service.canManageBridge()) {
                    await entry.service.startBridge().catch((error) => {
                        this.logger.error(`切换 ${entry.label} 的桥地址后启动失败：`, error.message)
                    })
                }
            }
            next.bridge = bridge
        }
        if (Object.keys(next).length === 0) throw new Error('没有可保存的账号设置')
        this.saveRegistry()
        return { account: this.accountSummary(entry) }
    }

    async removeAccount(id) {
        if (this.accounts.size <= 1) throw new Error('至少保留一个账号；只想停用可以清空密钥')
        const entry = this.entry(id)
        await entry.service.stopBridge().catch(() => {})
        entry.service.dispose()
        this.accounts.delete(entry.id)
        this.saveRegistry()
        return { removed: entry.id, account: this.primaryId(), accounts: this.listAccounts() }
    }

    async startAll() {
        const errors = []
        for (const entry of this.accounts.values()) {
            if (!entry.service.accountKey() || !entry.service.canManageBridge()) continue
            try {
                await entry.service.startBridge()
            } catch (error) {
                errors.push({ account: entry.id, message: error.message })
            }
        }
        return { accounts: this.listAccounts(), errors }
    }

    async stopAll() {
        const errors = []
        for (const entry of this.accounts.values()) {
            try {
                await entry.service.stopBridge()
            } catch (error) {
                errors.push({ account: entry.id, message: error.message })
            }
        }
        return { accounts: this.listAccounts(), errors }
    }

    /** 从 6700 起找第一个没人用、也没被别的账号占用的端口。 */
    async pickPort() {
        const used = new Set([...this.accounts.values()].map((entry) => entry.service.bridgePort))
        // 自动分配的桥总是绑本机；要远程绑定就在添加时显式给 bridge。
        const host = '127.0.0.1'
        const check = this.deps.isPortFree ?? portFree
        for (let port = PORT_BASE; port < PORT_LIMIT; port += 1) {
            if (used.has(port)) continue
            if (await check(host, port)) return port
        }
        throw new Error(`没有可用端口：${PORT_BASE}-${PORT_LIMIT - 1} 都被占用了`)
    }

    // ---- 兼容旧单账号的委托 ----

    setGate(key, patch, id) {
        return this.engine(id).setGate(key, patch)
    }

    /** 全局项写回 profile patch；多账号时 persona / bridge 按账号处理，不写全局。 */
    async setGlobal(patch = {}, id) {
        if (!this.managed) return this.primary().service.setGlobal(patch)
        const clean = { ...patch }
        let touched = null
        if (clean.persona !== undefined) {
            touched = await this.updateAccount(id ?? this.primaryId(), { persona: clean.persona })
            delete clean.persona
        }
        if (clean.bridge !== undefined) {
            touched = await this.updateAccount(id ?? this.primaryId(), { bridge: clean.bridge })
            delete clean.bridge
        }
        let next = {}
        if (Object.keys(clean).length > 0) next = await this.primary().service.setGlobal(clean)
        if (!touched && Object.keys(next).length === 0) throw new Error('没有可改的全局设置')
        return { ...next, ...(touched ? { account: touched.account } : {}) }
    }

    async startBridge(id) {
        return this.engine(id).startBridge()
    }

    async stopBridge(id) {
        return this.engine(id).stopBridge()
    }

    async restartBridge(id) {
        return this.engine(id).restartBridge()
    }

    ingest(event) {
        return this.primary().service.ingest(event)
    }

    tick(now) {
        for (const entry of this.accounts.values()) entry.service.tick(now)
    }

    ensureSession(conversation) {
        return this.primary().service.ensureSession(conversation)
    }

    /** 面板与路由用的快照：顶层仍是选中账号，另附账号列表。 */
    status(id) {
        let entry = this.primary()
        if (id) {
            try {
                entry = this.entry(id)
            } catch {
                // 账号刚被删掉时回到第一个，别让面板整页报错。
            }
        }
        return {
            ...entry.service.status(),
            account: entry.id,
            accountLabel: entry.label,
            accountLegacy: entry.legacy === true,
            managed: this.managed,
            accounts: this.listAccounts(),
            logFile: this.logger.file,
        }
    }

    get bridgeStatus() {
        return this.primary().service.bridgeStatus
    }

    get memory() {
        return this.primary().service.memory
    }

    get short() {
        return this.primary().service.short
    }

    get core() {
        return this.primary().service.core
    }

    get personas() {
        return this.primary().service.personas
    }

    get global() {
        return this.primary().service.global
    }

    get overrides() {
        return this.primary().service.overrides
    }

    get state() {
        return this.primary().service.state
    }

    get conversations() {
        return this.primary().service.conversations
    }

    get agents() {
        return this.primary().service.agents
    }

    labelFor(key) {
        return this.primary().service.labelFor(key)
    }

    displayName(kind, id) {
        return this.primary().service.displayName(kind, id)
    }

    takeMessages(key) {
        return this.primary().service.takeMessages(key)
    }

    send(key, segments) {
        return this.primary().service.send(key, segments)
    }

    recall(key, options) {
        return this.primary().service.recall(key, options)
    }

    personaText() {
        return this.primary().service.personaText()
    }

    personaDetails(id) {
        return this.primary().service.personaDetails(id)
    }

    savePersona(input) {
        return this.primary().service.savePersona(input)
    }

    deletePersona(id) {
        return this.primary().service.deletePersona(id)
    }

    memorySummary(key) {
        return this.primary().service.memorySummary(key)
    }

    recallFacts(key, options) {
        return this.primary().service.recallFacts(key, options)
    }

    memoryStats() {
        return this.primary().service.memoryStats()
    }

    moodState() {
        return this.primary().service.moodState()
    }

    moodPrompt() {
        return this.primary().service.moodPrompt()
    }

    adjustMood(delta) {
        return this.primary().service.adjustMood(delta)
    }

    resetMood() {
        return this.primary().service.resetMood()
    }

    judgeMood(key, userText, reply) {
        return this.primary().service.judgeMood(key, userText, reply)
    }

    importMemory(input) {
        return this.primary().service.importMemory(input)
    }

    compressNow(key, options) {
        return this.primary().service.compressNow(key, options)
    }

    recordUsage(usage) {
        return this.primary().service.recordUsage(usage)
    }
}
