// QQ 侧记忆桥：读 Aurabot 那边导出的「QQ 今天发生了什么」，塞进唤醒提示词。
//
// 数据来源（由 Aurabot 的 mondchat-memory 模块每天写出）：
//   <home>/qq-events/qq-memory.json
//   { generatedAt, updatedDay, days: ["2026-12-05"], total, byDay: { "2026-12-05": [{ at, chat, who, text }] } }
//
// 设计取舍：
//   - 只读，不写；文件不存在就当没有（不报错、不影响其他功能）
//   - 按 mtime 缓存，避免每轮都解析
//   - 最多取最近几条，压成一行一条，避免把提示词撑大
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const DEFAULT_MAX = 4
const MAX_TEXT = 80

export function createQqBridge({ home, file = '', log = null } = {}) {
    const path = file || join(home, 'qq-events', 'qq-memory.json')
    let cache = { mtime: 0, facts: [] }

    function build(j) {
        const days = Array.isArray(j?.days) && j.days.length ? j.days : Object.keys(j?.byDay || {})
        const all = []
        for (const day of days) {
            const list = j?.byDay?.[day]
            if (!Array.isArray(list)) continue
            for (const e of list) {
                if (!e || !e.text) continue
                all.push(e)
            }
        }
        all.sort((a, b) => Number(a.at || 0) - Number(b.at || 0))
        return all.slice(-Math.max(DEFAULT_MAX * 3, DEFAULT_MAX)).map((e) => {
            const chat = String(e.chat || '')
                .replace(/^private:/, 'QQ 私聊 ')
                .replace(/^group:/, 'QQ 群 ')
            const who = String(e.who || '某人')
            const text = String(e.text || '').replace(/\s+/g, ' ').slice(0, MAX_TEXT)
            return `${chat}｜${who}：${text}`
        })
    }

    function load() {
        try {
            const st = statSync(path)
            if (st.mtimeMs === cache.mtime) return cache.facts
            const facts = build(JSON.parse(readFileSync(path, 'utf8')))
            cache = { mtime: st.mtimeMs, facts }
            if (facts.length) log?.debug?.(`QQ 记忆桥：读到 ${facts.length} 条（${path}）`)
            return facts
        } catch (error) {
            if (error?.code !== 'ENOENT') log?.warn?.('QQ 记忆桥读取失败：', error.message)
            return cache.facts
        }
    }

    return {
        path,
        /** 最近 limit 条，新的在后 */
        context(limit = DEFAULT_MAX) {
            const facts = load()
            return facts.slice(-Math.max(1, Number(limit) || DEFAULT_MAX))
        },
        /** 用于判断「这一轮要不要重新注入」 */
        signature(limit = DEFAULT_MAX) {
            return this.context(limit).join('\u0001')
        },
    }
}
