export type ErrorCategory = 'connection' | 'auth' | 'rate_limit' | 'acp' | 'unknown';

export interface HumanizedError {
  category: ErrorCategory;
  title: string;
  suggestion: string;
  raw: string;
}

/**
 * Translates raw transport / HTTP / ACP errors into clear, actionable Chinese hints,
 * strictly separating connection failures, auth failures, 429 rate limits, and ACP failures.
 */
export function humanizeError(rawMessage: string | null | undefined): HumanizedError | null {
  if (!rawMessage || !rawMessage.trim()) return null;
  const raw = rawMessage.trim();
  const lower = raw.toLowerCase();

  if (lower.includes('429') || lower.includes('限流') || lower.includes('rate_limit')) {
    return {
      category: 'rate_limit',
      title: '触发平台发送频率限制（HTTP 429）',
      suggestion: '已按 Retry-After 自动退避，无需手动重发；若频繁触发请减少同时活跃会话或放慢回复节奏。',
      raw,
    };
  }

  if (
    lower.includes('acp') ||
    lower.includes('spawn') ||
    lower.includes('enoent') ||
    lower.includes('session/prompt') ||
    lower.includes('session/new')
  ) {
    const isTimeout = lower.includes('timeout');
    return {
      category: 'acp',
      title: isTimeout ? 'ACP Agent 响应超时（已强杀进程树，未重试）' : 'ACP Agent 启动或运行失败',
      suggestion: isTimeout
        ? 'Agent 在 45s 内无输出或总时长超过 180s；请检查模型密钥、网络或改用响应更快的模型。'
        : '请确认预设命令（如 opencode / gemini）已加入 PATH，且所需 API Key 环境变量已正确配置。',
      raw,
    };
  }

  if (
    lower.includes('401') ||
    lower.includes('403') ||
    lower.includes('account_frozen') ||
    lower.includes('unauthenticated') ||
    lower.includes('account_key') ||
    lower.includes('密钥')
  ) {
    return {
      category: 'auth',
      title: 'MondChat 鉴权失败或账号受限',
      suggestion: '请核对填入的 account_key 是否正确、未过期，并确认该 Agent 账号未被冻结或删除。',
      raw,
    };
  }

  if (
    lower.includes('econnrefused') ||
    lower.includes('enotfound') ||
    lower.includes('fetch failed') ||
    lower.includes('dispatch ws') ||
    lower.includes('socket') ||
    lower.includes('network') ||
    lower.includes('heartbeat') ||
    lower.includes('ready')
  ) {
    return {
      category: 'connection',
      title: '无法连接到 MondChat 服务器',
      suggestion: '请检查本机网络与账号配置的 API Base 地址是否可达；守护进程会自动指数退避重连。',
      raw,
    };
  }

  return {
    category: 'unknown',
    title: '运行异常',
    suggestion: '请查看下方日志尾部定位具体原因。',
    raw,
  };
}
