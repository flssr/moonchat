// 密钥落盘：不进 profile patch（那份 YAML 会进版本库），单独一个 0600 文件。
// 面板只写这里；服务的读取优先级是 secrets.json > config（旧配置还能用）。
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export function createSecretStore(home) {
    const file = join(home, 'secrets.json')
    const read = () => {
        try {
            const data = JSON.parse(readFileSync(file, 'utf8'))
            return {
                accountKey: typeof data?.accountKey === 'string' ? data.accountKey : '',
                accessToken: typeof data?.accessToken === 'string' ? data.accessToken : '',
            }
        } catch {
            return { accountKey: '', accessToken: '' }
        }
    }
    const write = (patch = {}) => {
        const next = { ...read() }
        if (patch.accountKey !== undefined) next.accountKey = String(patch.accountKey ?? '').trim()
        if (patch.accessToken !== undefined) next.accessToken = String(patch.accessToken ?? '').trim()
        mkdirSync(dirname(file), { recursive: true })
        const tmp = `${file}.tmp`
        writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 })
        renameSync(tmp, file)
        try {
            chmodSync(file, 0o600)
        } catch {
            // Windows 上 chmod 基本无效，忽略。
        }
        return next
    }
    return { file, read, write }
}

/** 面板只看到「有没有配」和末 4 位，不回显完整密钥。 */
export function maskSecret(value) {
    const text = String(value ?? '').trim()
    if (!text) return ''
    return text.length <= 4 ? '••••' : `••••${text.slice(-4)}`
}
