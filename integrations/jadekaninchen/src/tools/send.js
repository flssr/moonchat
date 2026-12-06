// mondchat_send：在当前会话里发言。切段、限流与落库都在桥和 Biz，这里只做校验与转发。
import { textBlock, oneBotText } from './present.js'

export const NAME = 'mondchat_send'

export function createSendTool(key, service) {
    return {
        name: NAME,
        description: `在 ${service.labelFor(key)} 里发言。长回复会自动拆成几条发（约 120 字一条，中间有停顿）；也可以直接用 ||| 分隔。`,
        parameters: {
            type: 'object',
            properties: { text: { type: 'string', description: '要发的内容' } },
            required: ['text'],
            additionalProperties: false,
        },
        output: {
            schema: {
                type: 'object',
                properties: {
                    message_id: { type: 'string' },
                    sent: { type: 'integer' },
                    failed: { type: 'string' },
                },
            },
            render: (_args, value) => {
                const count = Number(value?.sent) || 1
                const head = count > 1 ? `已发送（${count} 条）` : '已发送'
                const failure = value?.failed ? `；第 ${count + 1} 条失败：${value.failed}` : ''
                return textBlock(`${head}${failure}`)
            },
        },
        async execute(args) {
            const text = String(args?.text ?? '').trim()
            if (!text) throw new Error('text 不能为空')
            return service.send(key, oneBotText(text), { split: true })
        },
    }
}
