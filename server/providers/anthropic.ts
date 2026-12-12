import Anthropic from "@anthropic-ai/sdk";
import {
  ProviderError,
  type ChatMessage,
  type LLMProvider,
  type LLMStreamOptions,
  type StreamChunk,
  type StreamFinishReason,
  type StreamUsage,
} from "./types";

export interface AnthropicProviderOptions {
  apiKey?: string;
  fetch?: typeof globalThis.fetch;
}

function mapAnthropicStopReason(
  stopReason: string | null | undefined,
): StreamFinishReason {
  switch (stopReason) {
    case "end_turn":
    case "stop_sequence":
      return "stop";
    case "max_tokens":
      return "length";
    case "refusal":
      return "safety";
    default:
      return "stop";
  }
}

function parseRetryAfterMs(headers: Headers | undefined): number | undefined {
  const raw = headers?.get("retry-after");
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    return Math.max(0, dateMs - Date.now());
  }
  return undefined;
}

export function classifyAnthropicError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;

  if (err instanceof Anthropic.APIConnectionTimeoutError) {
    return new ProviderError("timeout", err.message, { cause: err });
  }

  if (err instanceof Anthropic.APIError) {
    const status = err.status;
    if (status === 429 || status === 529) {
      return new ProviderError("rate_limit", err.message, {
        status,
        retryAfterMs: parseRetryAfterMs(err.headers),
        cause: err,
      });
    }
    if (status === 408 || status === 504) {
      return new ProviderError("timeout", err.message, { status, cause: err });
    }
    return new ProviderError("network", err.message, { status, cause: err });
  }

  const message = err instanceof Error ? err.message : String(err);
  if (/429|529|overloaded|rate.?limit/i.test(message)) {
    return new ProviderError("rate_limit", message, { cause: err });
  }
  if (/timeout|timed out|ETIMEDOUT/i.test(message)) {
    return new ProviderError("timeout", message, { cause: err });
  }
  return new ProviderError("network", message, { cause: err });
}

export class AnthropicProvider implements LLMProvider {
  private readonly client: Anthropic;

  constructor(options: AnthropicProviderOptions = {}) {
    const apiKey = options.apiKey ?? process.env.ANTHROPIC_API_KEY;
    if (!apiKey?.trim()) {
      throw new ProviderError("network", "ANTHROPIC_API_KEY is not configured.");
    }
    this.client = new Anthropic({
      apiKey,
      maxRetries: 0,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  }

  async *stream(
    messages: ChatMessage[],
    options: LLMStreamOptions,
  ): AsyncGenerator<StreamChunk> {
    const systemParts: string[] = [];
    const apiMessages: Array<{ role: "user" | "assistant"; content: string }> = [];

    for (const msg of messages) {
      if (msg.role === "system") {
        systemParts.push(msg.content);
      } else {
        apiMessages.push({ role: msg.role, content: msg.content });
      }
    }

    try {
      // Note: Claude Haiku 5.5/4.5 on this API rejects `temperature` ("Extra inputs are not permitted"),
      // so temperature is intentionally omitted here.
      const stream = this.client.messages.stream(
        {
          model: options.model,
          system: systemParts.length > 0 ? systemParts.join("\n\n") : undefined,
          messages: apiMessages,
          max_tokens: options.maxOutputTokens,
        },
        options.signal ? { signal: options.signal } : undefined,
      );

      for await (const event of stream) {
        if (options.signal?.aborted) {
          throw options.signal.reason ?? new Error("Aborted");
        }
        if (
          event.type === "content_block_delta" &&
          event.delta.type === "text_delta" &&
          event.delta.text.length > 0
        ) {
          yield { textDelta: event.delta.text };
        } else if (
          event.type === "message_start" ||
          (event.type === "content_block_delta" &&
            event.delta.type === "thinking_delta")
        ) {
          // Heartbeat so thinking tokens clear the first-token liveness timer
          yield { textDelta: "" };
        }
      }

      const finalMsg = await stream.finalMessage();
      const rawUsage = finalMsg.usage;
      const totalInputTokens =
        typeof rawUsage?.input_tokens === "number"
          ? rawUsage.input_tokens +
            (rawUsage.cache_creation_input_tokens ?? 0) +
            (rawUsage.cache_read_input_tokens ?? 0)
          : null;

      const usage: StreamUsage = {
        promptTokens: totalInputTokens,
        completionTokens:
          typeof rawUsage?.output_tokens === "number" ? rawUsage.output_tokens : null,
        thinkingTokens: rawUsage?.output_tokens_details?.thinking_tokens ?? null,
      };

      yield {
        textDelta: "",
        finishReason: mapAnthropicStopReason(finalMsg.stop_reason),
        usage,
      };
    } catch (err) {
      if (options.signal?.aborted) {
        throw err;
      }
      throw classifyAnthropicError(err);
    }
  }
}
