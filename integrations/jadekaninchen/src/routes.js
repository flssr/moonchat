// 面板用的 HTTP 路由：只做协议转换，把请求交给 service。
// 路由注册进宿主的共享 /api 通道（与其它插件同一套会话鉴权），不自己起服务器。
// 所有账号相关动作都认 `account`（body 或 ?account=）；不传就用第一个账号。

const STATUS_PATH = '/api/mondchat/status'
const BRIDGE_PATH = '/api/mondchat/bridge'
const SETTINGS_PATH = '/api/mondchat/settings'
const PERSONAS_PATH = '/api/mondchat/personas'
const MEMORY_PATH = '/api/mondchat/memory'
const MOOD_PATH = '/api/mondchat/mood'
const LOG_PATH = '/api/mondchat/log'
const ACCOUNTS_PATH = '/api/mondchat/accounts'

const json = (body, status = 200) => new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
})

const readBody = async (request) => {
    try {
        return await request.json()
    } catch {
        return {}
    }
}

const accountOf = (request, body = {}) => {
    const url = new URL(String(request?.url || '/'), 'http://localhost')
    return String(body?.account ?? url.searchParams.get('account') ?? '').trim()
}

/** 注册插件路由；没有 connection 服务的环境（比如自检）就什么也不做。 */
export function registerRoutes(ctx, service, { log = () => {} } = {}) {
    const connection = ctx.get('connection')
    if (!connection?.fetch?.register) return

    const register = (path, methods, handler) => {
        ctx.effect(() => connection.fetch.register({
            path,
            methods,
            requestBody: 'buffered',
            fetch: handler,
        }), `mondchat: ${path}`)
    }

    register(STATUS_PATH, ['GET'], async (request) => {
        try {
            return json(service.status(accountOf(request)))
        } catch (error) {
            log('读取状态失败：', error.message)
            return json({ error: String(error.message ?? error) }, 500)
        }
    })

    // 插件日志：所有账号共用一个文件；默认返回最后 200 行，`?download=1` 直接下载。
    register(LOG_PATH, ['GET'], async (request) => {
        const url = new URL(request.url, 'http://localhost')
        const download = url.searchParams.get('download') === '1'
        const lines = Number(url.searchParams.get('lines')) || 0
        const text = download || lines <= 0 ? service.logger.read() : service.logger.tail(lines)
        return new Response(text, {
            headers: {
                'content-type': 'text/plain; charset=utf-8',
                ...(download ? { 'content-disposition': 'attachment; filename="jadekaninchen.log"' } : {}),
            },
        })
    })

    register(BRIDGE_PATH, ['POST'], async (request) => {
        const body = await readBody(request)
        const account = accountOf(request, body)
        try {
            if (body.action === 'start') {
                await service.startBridge(account)
            } else if (body.action === 'stop') {
                await service.stopBridge(account)
            } else if (body.action !== 'restart') {
                return json({ error: 'action 只能是 start / stop / restart' }, 400)
            } else {
                await service.restartBridge(account)
            }
            return json({ bridge: service.status(account).bridge, account })
        } catch (error) {
            log('桥操作失败：', error.message)
            return json({ error: String(error.message ?? error) }, 400)
        }
    })

    register(ACCOUNTS_PATH, ['POST'], async (request) => {
        const body = await readBody(request)
        try {
            if (body.action === 'add') {
                const result = await service.addAccount({
                    label: body.label,
                    accountKey: body.accountKey,
                    accessToken: body.accessToken,
                    persona: body.persona,
                    bridge: body.bridge,
                    autoStart: body.autoStart,
                    start: body.start,
                })
                return json({ ...result, accounts: service.listAccounts() })
            }
            if (body.action === 'update') {
                if (!body.id) return json({ error: '缺少账号 id' }, 400)
                const result = await service.updateAccount(body.id, {
                    label: body.label,
                    persona: body.persona,
                    accountKey: body.accountKey,
                    accessToken: body.accessToken,
                    bridge: body.bridge,
                    autoStart: body.autoStart,
                })
                return json({ ...result, accounts: service.listAccounts() })
            }
            if (body.action === 'remove') {
                if (!body.id) return json({ error: '缺少账号 id' }, 400)
                return json(await service.removeAccount(body.id))
            }
            if (body.action === 'start-all') return json(await service.startAll())
            if (body.action === 'stop-all') return json(await service.stopAll())
            return json({ error: 'action 只能是 add / update / remove / start-all / stop-all' }, 400)
        } catch (error) {
            log('账号操作失败：', error.message)
            return json({ error: String(error.message ?? error) }, 400)
        }
    })

    register(PERSONAS_PATH, ['POST'], async (request) => {
        const body = await readBody(request)
        try {
            const engine = service.engine(accountOf(request, body))
            if (body.action === 'read') {
                const persona = engine.personaDetails(body.id)
                if (!persona) return json({ error: '人格不存在' }, 404)
                return json({ persona, template: engine.personas.template })
            }
            if (body.action === 'save') {
                return json({
                    ...engine.savePersona({
                        id: body.id,
                        name: body.name,
                        description: body.description,
                        tags: body.tags,
                        body: body.body,
                    }),
                    template: engine.personas.template,
                })
            }
            if (body.action === 'delete') {
                return json(engine.deletePersona(body.id))
            }
            if (body.action === 'template') {
                return json({ template: engine.personas.template })
            }
            return json({ error: 'action 只能是 read / save / delete / template' }, 400)
        } catch (error) {
            log('人格操作失败：', error.message)
            return json({ error: String(error.message ?? error) }, 400)
        }
    })

    register(MEMORY_PATH, ['POST'], async (request) => {
        const body = await readBody(request)
        try {
            if (body.action !== 'import') return json({ error: 'action 只能是 import' }, 400)
            return json(service.engine(accountOf(request, body)).importMemory(body.data))
        } catch (error) {
            log('导入记忆失败：', error.message)
            return json({ error: String(error.message ?? error) }, 400)
        }
    })

    register(MOOD_PATH, ['POST'], async (request) => {
        const body = await readBody(request)
        try {
            const engine = service.engine(accountOf(request, body))
            if (body.action === 'adjust') return json({ mood: engine.adjustMood(body.delta) })
            if (body.action === 'reset') return json({ mood: engine.resetMood() })
            return json({ error: 'action 只能是 adjust / reset' }, 400)
        } catch (error) {
            log('调整心情失败：', error.message)
            return json({ error: String(error.message ?? error) }, 400)
        }
    })

    register(SETTINGS_PATH, ['POST'], async (request) => {
        const body = await readBody(request)
        const account = accountOf(request, body)
        try {
            const view = { bridge: service.status(account).bridge, account }
            if (body.global && typeof body.global === 'object') {
                view.global = await service.setGlobal(body.global, account)
                // 全局项写回 patch 后会重装插件，这里只确认已受理。
                view.reload = true
            }
            if (body.gate && typeof body.gate === 'object' && body.gate.conversation) {
                const { conversation, ...patch } = body.gate
                view.gate = service.engine(account).setGate(String(conversation), patch)
            }
            if (view.global === undefined && view.gate === undefined) {
                return json({ error: '要么给 global，要么给 gate' }, 400)
            }
            return json(view)
        } catch (error) {
            log('改设置失败：', error.message)
            return json({ error: String(error.message ?? error) }, 400)
        }
    })
}
