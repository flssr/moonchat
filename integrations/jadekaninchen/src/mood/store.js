// 心情状态的持久化：一个 JSON 文件，值按半衰期回落；历史只留最近 20 条。
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

import {
    MOOD_BASELINE,
    clampMood,
    decayedMood,
    moodLevel,
    scoreMoodText,
} from '../model/mood.js'

const HISTORY_LIMIT = 20
const REASON_LIMIT = 60

const empty = () => ({ value: MOOD_BASELINE, at: Date.now(), reason: '', history: [] })

const clip = (value, limit = REASON_LIMIT) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, limit)

function normalize(raw) {
    return {
        value: clampMood(Number(raw?.value) || MOOD_BASELINE),
        at: Number(raw?.at) || Date.now(),
        reason: clip(raw?.reason),
        history: Array.isArray(raw?.history) ? raw.history.slice(0, HISTORY_LIMIT) : [],
    }
}

export function createMoodStore({ file, halfLifeHours = 3 } = {}) {
    if (!file) throw new Error('心情文件路径不能为空')
    mkdirSync(dirname(file), { recursive: true })
    let cache = null

    function load() {
        if (cache) return cache
        try {
            cache = normalize(JSON.parse(readFileSync(file, 'utf8')))
        } catch {
            cache = empty()
        }
        return cache
    }

    function save(next) {
        cache = next
        const temp = `${file}.tmp`
        writeFileSync(temp, JSON.stringify(next, null, 2))
        renameSync(temp, file)
    }

    function current(now = Date.now()) {
        const state = load()
        return decayedMood(state.value, state.at, halfLifeHours, now)
    }

    function state(now = Date.now()) {
        const value = current(now)
        const stored = load()
        return {
            value,
            level: moodLevel(value),
            reason: stored.reason,
            at: stored.at,
            history: stored.history,
        }
    }

    function nudge(delta, reason, now = Date.now()) {
        const change = Math.round(Number(delta))
        if (!Number.isFinite(change) || change === 0) return state(now)
        const previous = current(now)
        const value = clampMood(previous + change)
        const note = clip(reason)
        save({
            value,
            at: now,
            reason: note,
            history: [{ at: now, from: previous, to: value, reason: note }, ...load().history].slice(0, HISTORY_LIMIT),
        })
        return state(now)
    }

    /** 一句话推一下心情；不是对她说的群聊由调用方给的 weight 折减。 */
    function observe(text, { weight = 1, now = Date.now() } = {}) {
        const base = scoreMoodText(text)
        if (!base) return state(now)
        const change = Math.round(base * weight)
        if (!change) return state(now)
        return nudge(change, `对方说「${clip(text, 20)}」`, now)
    }

    function reset(reason = '手动重置', now = Date.now()) {
        const previous = current(now)
        save({
            value: MOOD_BASELINE,
            at: now,
            reason: '',
            history: [{ at: now, from: previous, to: MOOD_BASELINE, reason: clip(reason) }, ...load().history]
                .slice(0, HISTORY_LIMIT),
        })
        return state(now)
    }

    return { file, current, state, nudge, observe, reset }
}
