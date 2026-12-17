import type {
  BackgroundLlmMessage,
  BackgroundLlmPort,
  ConversationKey,
  ConversationRuntime,
  DirectLlmPresetConfig,
  RuntimeTurnInput,
  RuntimeTurnResult,
} from "@jadekaninchen/core";

export interface DirectLlmAdapterOptions {
  preset: DirectLlmPresetConfig;
  apiKey?: string;
  fetchImpl?: typeof fetch;
}

interface OpenAiToolCall {
  id: string;
  type: "function";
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
export class DirectLlmAdapter
  implements ConversationRuntime, BackgroundLlmPort
{
  readonly type = "direct-llm" as const;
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
    return "";
  }

  private endpointUrl(): string {
    const base = this.preset.baseUrl.replace(/\/+$/, "");
    return base.endsWith("/chat/completions")
      ? base
      : `${base}/chat/completions`;
  }

  async complete(input: {
    messages: BackgroundLlmMessage[];
    temperature?: number;
    maxTokens?: number;
    jsonMode?: boolean;
  }): Promise<{
    text: string;
    usage?: { promptTokens?: number; completionTokens?: number };
  }> {
    const body: Record<string, unknown> = {
      model: this.preset.model,
      messages: input.messages,
      temperature: input.temperature ?? this.preset.temperature ?? 0.7,
      max_tokens: input.maxTokens ?? this.preset.maxTokens ?? 800,
    };
    if (input.jsonMode) {
      body.response_format = { type: "json_object" };
    }

    const res = await this.postChat(body);
    const content = res.choices?.[0]?.message?.content ?? "";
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
      "Call `mondchat_send` to reply, or output `<silence/>` without calling any tool if you choose to stay silent.",
      "Keep replies concise and natural for chat.",
    ];
    if (input.context.persona?.content) {
      systemParts.push(`\nPersona:\n${input.context.persona.content}`);
    }
    if (input.context.mood && input.context.mood.level !== "normal") {
      systemParts.push(
        `\n<mood level="${input.context.mood.level}"${input.context.mood.toneTag ? ` tone="${input.context.mood.toneTag}"` : ""}${input.context.mood.reason ? ` reason="${input.context.mood.reason}"` : ""}>\nReflect this tone naturally; never announce your numeric mood score.\n</mood>`,
      );
    }
    if (input.context.memorySummary || input.context.memoryFacts.length > 0) {
      const memLines: string[] = ['\n<memory data-only="true">'];
      if (input.context.memorySummary)
        memLines.push(`Summary: ${input.context.memorySummary}`);
      if (input.context.memoryFacts.length > 0) {
        memLines.push(
          "Facts:",
          ...input.context.memoryFacts.map((f) => `- ${f}`),
        );
      }
      memLines.push("</memory>");
      systemParts.push(memLines.join("\n"));
    }
    if (history.length === 0 && input.context.recentRawLines.length > 0) {
      systemParts.push(
        `\nRecent history:\n${input.context.recentRawLines.slice(-12).join("\n")}`,
      );
    }

    const userText = input.context.messages.length
      ? input.context.messages
          .map((m) => `[${m.senderId}] ${m.text}`)
          .join("\n")
      : "[Proactive check-in] Decide naturally whether to send a short message via mondchat_send or stay silent with <silence/>.";

    const messages: BackgroundLlmMessage[] = [
      { role: "system", content: systemParts.join("\n") },
      ...history.slice(-12),
      { role: "user", content: userText },
    ];

    const toolSpecs: Array<Record<string, unknown>> = [
      {
        type: "function",
        function: {
          name: "mondchat_send",
          description:
            "Send a text message to the current MondChat conversation.",
          parameters: {
            type: "object",
            properties: {
              text: { type: "string" },
              reply_to_message_id: { type: "string" },
            },
            required: ["text"],
          },
        },
      },
    ];
    if (input.tools.remember) {
      toolSpecs.push({
        type: "function",
        function: {
          name: "mondchat_remember",
          description: "Save a long-term fact for this conversation.",
          parameters: {
            type: "object",
            properties: {
              fact: { type: "string" },
              topic: { type: "string" },
            },
            required: ["fact"],
          },
        },
      });
    }

    const response = await this.postChat({
      model: this.preset.model,
      messages,
      temperature: this.preset.temperature ?? 0.7,
      max_tokens: this.preset.maxTokens ?? 800,
      tools: toolSpecs,
    });

    const assistantMsg = response.choices?.[0]?.message;
    let sentViaTool = false;
    let sentCount = 0;
    let assistantReplyForHistory = "";

    if (assistantMsg?.tool_calls?.length) {
      for (const tc of assistantMsg.tool_calls) {
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(tc.function?.arguments || "{}") as Record<
            string,
            unknown
          >;
        } catch {
          continue;
        }
        if (tc.function?.name === "mondchat_remember" && input.tools.remember) {
          const fact =
            typeof parsed.fact === "string" ? parsed.fact.trim() : "";
          const topic =
            typeof parsed.topic === "string"
              ? parsed.topic.trim() || undefined
              : undefined;
          if (fact) await input.tools.remember(fact, topic);
          continue;
        }
        if (tc.function?.name !== "mondchat_send") continue;
        const text = typeof parsed.text === "string" ? parsed.text : "";
        const replyTo =
          typeof parsed.reply_to_message_id === "string"
            ? parsed.reply_to_message_id
            : undefined;
        if (text.trim()) {
          const sent = await input.tools.sendMessage({
            text,
            replyToMessageId: replyTo,
          });
          sentViaTool = true;
          sentCount += sent.sentCount;
          assistantReplyForHistory = text;
        }
      }
    }

    const rawText = (assistantMsg?.content ?? "").trim();
    const isSilence = !rawText || rawText === "<silence/>";

    if (!sentViaTool && !isSilence) {
      assistantReplyForHistory = rawText;
    }

    history.push({ role: "user", content: userText });
    if (assistantReplyForHistory) {
      history.push({ role: "assistant", content: assistantReplyForHistory });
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

  async resetConversation(
    accountId: string,
    conversationKey: ConversationKey,
  ): Promise<void> {
    this.historyByConv.delete(`${accountId}::${conversationKey}`);
  }

  async shutdown(): Promise<void> {
    this.historyByConv.clear();
  }

  private async postChat(
    body: Record<string, unknown>,
  ): Promise<OpenAiChatResponse> {
    const apiKey = this.resolveApiKey();
    const headers: Record<string, string> = {
      "content-type": "application/json",
    };
    if (apiKey) {
      headers.authorization = `Bearer ${apiKey}`;
    }

    const res = await this.fetchImpl(this.endpointUrl(), {
      method: "POST",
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
