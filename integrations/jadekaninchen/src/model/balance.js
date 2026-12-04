// 余额记账：用户填余额与单价，插件按自己发起的宿主模型调用（压缩 / 心情判定 / 记忆整理）
// 的 usage 折算花费，低于阈值时私聊提醒一次。
//
// 只统计插件自己发起的调用：主对话的 token 由宿主决定，插件看不到，
// 所以「剩余」是估算值，面板里给的是「估算已花」。

export const DEFAULT_BALANCE = {
    amount: 0,
    low: 5,
    pricePerMillion: 0,
    cooldownHours: 6,
}

const positive = (value, fallback) => {
    const number = Number(value)
    return Number.isFinite(number) && number > 0 ? number : fallback
}

const amount = (value) => {
    const number = Number(value)
    return Number.isFinite(number) && number >= 0 ? number : 0
}

export function normalizeBalance(raw = {}) {
    return {
        amount: amount(raw.amount ?? DEFAULT_BALANCE.amount),
        low: amount(raw.low ?? DEFAULT_BALANCE.low),
        pricePerMillion: amount(raw.pricePerMillion ?? DEFAULT_BALANCE.pricePerMillion),
        cooldownHours: positive(raw.cooldownHours, DEFAULT_BALANCE.cooldownHours),
    }
}

/** usage 字段各宿主叫法不一，取到哪个算哪个；都拿不到就当 0。 */
export function tokensOf(usage) {
    if (!usage || typeof usage !== 'object') return 0
    const input = Number(usage.inputTokens ?? usage.promptTokens ?? 0)
    const output = Number(usage.outputTokens ?? usage.completionTokens ?? 0)
    const total = Number(usage.totalTokens ?? 0)
    const sum = (Number.isFinite(input) ? input : 0) + (Number.isFinite(output) ? output : 0)
    if (sum > 0) return sum
    return Number.isFinite(total) && total > 0 ? total : 0
}

/** 一次调用的美元花费；单价是「每百万 token」。 */
export function costOf(usage, pricePerMillion) {
    const price = Number(pricePerMillion)
    if (!Number.isFinite(price) || price <= 0) return 0
    return (tokensOf(usage) / 1_000_000) * price
}

export function remainingOf(balance, spent) {
    const left = Number(balance.amount) - (Number(spent) || 0)
    return Number.isFinite(left) ? left : 0
}

/** 冷却期过了、且余额已到阈值以下才提醒。 */
export function shouldWarn(balance, spent, lastNotifiedAt, now = Date.now()) {
    if (!(Number(balance.low) > 0)) return false
    if (remainingOf(balance, spent) > Number(balance.low)) return false
    const cooldownMs = positive(balance.cooldownHours, DEFAULT_BALANCE.cooldownHours) * 3_600_000
    return !lastNotifiedAt || now - Number(lastNotifiedAt) >= cooldownMs
}
