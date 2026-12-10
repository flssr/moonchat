import type {
  BackgroundLlmMessage,
  BackgroundLlmPort,
  ConversationKey,
  ConversationRuntime,
  DirectLlmPresetConfig,
  RuntimeTurnInput,
  RuntimeTurnResult,
} from '@jadekaninchen/core';

export interface DirectLlmAdapterOptions {
  preset: DirectLlmPresetConfig;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

interface OpenAiToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

interface OpenAiChatResponse {
  choices?: Array<{
    message?: {
      role?: string;
      content?: string | null;
      tool_calls?: OpenAiToolCall[];
    };
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

/**
 * Lightweight Direct-LLM adapter (OpenAI-compatible `/v1/chat/completions`).
 * Serves both:
 *   1. `ConversationRuntime` (minimal usable standalone runtime without ACP)
 *   2. `BackgroundLlmPort` (ready for Phase 1 MemoryService & MoodService reuse)
 */
export class DirectLlmAdapter implements ConversationRuntime, BackgroundLlmPort {
  readonly type = 'direct-llm' as const;
  private readonly preset: DirectLlmPresetConfig;
  private readonly explicitApiKey?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly historyByConv = new Map<string, BackgroundLlmMessage[]>();

  constructor(options: DirectLlmAdapterOptions) {
    this.preset = options.preset;
    this.explicitApiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private resolveApiKey(): string {
    if (this.explicitApiKey?.trim()) return this.explicitApiKey.trim();
    if (this.preset.apiKey?.trim()) return this.preset.apiKey.trim();
    if (this.preset.apiKeyEnv) {
      const fromEnv = process.env[this.preset.apiKeyEnv]?.trim();
      if (fromEnv) return fromEnv;
    }
    return '';
  }

  private endpointUrl(): string {
    const base = this.preset.baseUrl.replace(/\/+$/, '');
    return base.endsWith('/chat/completions') ? base : `${base}/chat/completions`;
  }

  async complete(input: {
    messages: BackgroundLlmMessage[];
    temperature?: number;
    maxTokens?: number;
    jsonMode?: boolean;
  }): Promise<{ text: string; usage?: { promptTokens?: number; completionTokens?: number } }> {
    const body: Record<string, unknown> = {
      model: this.preset.model,
      messages: input.messages,
      temperature: input.temperature ?? this.preset.temperature ?? 0.7,
      max_tokens: input.maxTokens ?? this.preset.maxTokens ?? 800,
    };
    if (input.jsonMode) {
      body.response_format = { type: 'json_object' };
    }

    const res = await this.postChat(body);
    const content = res.choices?.[0]?.message?.content ?? '';
    return {
      text: String(content),
      usage: res.usage
        ? {
            promptTokens: res.usage.prompt_tokens,
            completionTokens: res.usage.completion_tokens,
          }
        : undefined,
    };
  }

  async runTurn(input: RuntimeTurnInput): Promise<RuntimeTurnResult> {
    const started = Date.now();
    const key = `${input.accountId}::${input.conversationKey}`;
    const history = this.historyByConv.get(key) ?? [];

    const systemParts: string[] = [
      `You are replying in MondChat conversation ${input.conversationKey} (${input.context.conversationType}) as ${input.context.selfDisplayName || input.accountId}.`,
      'Call `mondchat_send` to reply, or output `<silence/>` without calling any tool if you choose to stay silent.',
      'Keep replies concise and natural for chat.',
    ];
    if (input.context.persona?.content) {
      systemParts.push(`\nPersona:\n${input.context.persona.content}`);
    }
    if (input.context.memorySummary) {
      systemParts.push(`\n<memory data-only="true">\n${input.context.memorySummary}\n</memory>`);
    }

    const userText = input.context.messages
      .map((m) => `[${m.senderId}] ${m.text}`)
      .join('\n');

    const messages: BackgroundLlmMessage[] = [
      { role: 'system', content: systemParts.join('\n') },
      ...history.slice(-12),
      { role: 'user', content: userText },
    ];

    const response = await this.postChat({
      model: this.preset.model,
      messages,
      temperature: this.preset.temperature ?? 0.7,
      max_tokens: this.preset.maxTokens ?? 800,
      tools: [
        {
          type: 'function',
          function: {
            name: 'mondchat_send',
            description: 'Send a text message to the current MondChat conversation.',
            parameters: {
              type: 'object',
              properties: {
                text: { type: 'string' },
                reply_to_message_id: { type: 'string' },
              },
              required: ['text'],
            },
          },
        },
      ],
    });

    const assistantMsg = response.choices?.[0]?.message;
    let sentViaTool = false;
    let sentCount = 0;
    let assistantReplyForHistory = '';

    if (assistantMsg?.tool_calls?.length) {
      for (const tc of assistantMsg.tool_calls) {
        if (tc.function?.name !== 'mondchat_send') continue;
        let parsed: { text?: string; reply_to_message_id?: string };
        try {
          parsed = JSON.parse(tc.function.arguments || '{}') as {
            text?: string;
            reply_to_message_id?: string;
          };
        } catch {
          continue;
        }
        if (parsed.text && parsed.text.trim()) {
          const sent = await input.tools.sendMessage({
            text: parsed.text,
            replyToMessageId: parsed.reply_to_message_id,
          });
          sentViaTool = true;
          sentCount += sent.sentCount;
          assistantReplyForHistory = parsed.text;
        }
      }
    }

    const rawText = (assistantMsg?.content ?? '').trim();
    const isSilence = !rawText || rawText === '<silence/>';

    if (!sentViaTool && !isSilence) {
      assistantReplyForHistory = rawText;
    }

    history.push({ role: 'user', content: userText });
    if (assistantReplyForHistory) {
      history.push({ role: 'assistant', content: assistantReplyForHistory });
    }
    this.historyByConv.set(key, history.slice(-20));

    return {
      sentViaTool,
      sentCount,
      inBandText: !sentViaTool && !isSilence ? rawText : null,
      silent: !sentViaTool && isSilence,
      durationMs: Date.now() - started,
    };
  }

  async resetConversation(accountId: string, conversationKey: ConversationKey): Promise<void> {
    this.historyByConv.delete(`${accountId}::${conversationKey}`);
  }

  async shutdown(): Promise<void> {
    this.historyByConv.clear();
  }

  private async postChat(body: Record<string, unknown>): Promise<OpenAiChatResponse> {
    const apiKey = this.resolveApiKey();
    const headers: Record<string, string> = {
      'content-type': 'application/json',
    };
    if (apiKey) {
      headers.authorization = `Bearer ${apiKey}`;
    }

    const res = await this.fetchImpl(this.endpointUrl(), {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.preset.timeoutMs ?? 45_000),
    });

    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Direct-LLM HTTP ${res.status}: ${text.slice(0, 300)}`);
    }
    return JSON.parse(text) as OpenAiChatResponse;
  }
}
