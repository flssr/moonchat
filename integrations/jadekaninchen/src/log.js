// 插件日志：落文件 + 照常打控制台，面板可以导出。
// 日志写失败（磁盘满、没权限）只丢日志，不能把业务带崩。
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

const MAX_BYTES = 1024 * 1024

const toText = (value) => {
    if (value instanceof Error) return value.stack ?? value.message
    if (typeof value === 'string') return value
    try {
        return JSON.stringify(value)
    } catch {
        return String(value)
    }
}

export function createLogger(home) {
    const file = join(home, 'jadekaninchen.log')
    const read = () => {
        try {
            return readFileSync(file, 'utf8')
        } catch {
            return ''
        }
    }
    const write = (level, args) => {
        const line = `${new Date().toISOString()} ${level} ${args.map(toText).join(' ')}`
        try {
            mkdirSync(dirname(file), { recursive: true })
            if (existsSync(file) && statSync(file).size > MAX_BYTES) renameSync(file, `${file}.1`)
            appendFileSync(file, `${line}\n`)
        } catch {
            // 只丢日志。
        }
        return line
    }
    return {
        file,
        info: (...args) => {
            write('INFO', args)
            console.log('[jadekaninchen]', ...args)
        },
        error: (...args) => {
            write('ERROR', args)
            console.error('[jadekaninchen]', ...args)
        },
        read,
        tail: (lines = 200) => read().split('\n').slice(-Math.max(1, Number(lines) || 200)).join('\n'),
    }
}
