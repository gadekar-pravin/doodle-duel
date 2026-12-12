import { GoogleGenAI, ThinkingLevel, type Content } from "@google/genai";
import {
  ProviderError,
  type ChatMessage,
  type LLMProvider,
  type LLMStreamOptions,
  type StreamChunk,
  type StreamFinishReason,
  type StreamUsage,
} from "./types";

export interface GeminiProviderOptions {
  apiKey?: string;
  jsonMode?: boolean;
  thinkingLevel?: ThinkingLevel;
  client?: Pick<GoogleGenAI, "models">;
}

function mapGeminiFinishReason(raw: string | undefined): StreamFinishReason | undefined {
  if (!raw) return undefined;
  switch (raw) {
    case "STOP":
      return "stop";
    case "MAX_TOKENS":
      return "length";
    case "SAFETY":
    case "RECITATION":
    case "BLOCKLIST":
    case "PROHIBITED_CONTENT":
    case "SPII":
    case "IMAGE_SAFETY":
      return "safety";
    default:
      return "error";
  }
}

function classifyGeminiError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;

  const message = err instanceof Error ? err.message : String(err);
  const status =
    typeof err === "object" && err !== null && "status" in err && typeof err.status === "number"
      ? err.status
      : undefined;

  if (
    status === 429 ||
    status === 503 ||
    /429|RESOURCE_EXHAUSTED|rate.?limit|quota/i.test(message)
  ) {
    return new ProviderError("rate_limit", message, { status, cause: err });
  }

  if (/SAFETY|PROHIBITED_CONTENT|blocked/i.test(message)) {
    return new ProviderError("safety", message, { status, cause: err });
  }

  if (/timeout|timed out|ETIMEDOUT/i.test(message)) {
    return new ProviderError("timeout", message, { status, cause: err });
  }

  return new ProviderError("network", message, { status, cause: err });
}

export class GeminiProvider implements LLMProvider {
  private readonly client: Pick<GoogleGenAI, "models">;
  private readonly jsonMode: boolean;
  private readonly thinkingLevel: ThinkingLevel;

  constructor(options: GeminiProviderOptions = {}) {
    if (options.client) {
      this.client = options.client;
    } else {
      const apiKey = options.apiKey ?? process.env.GEMINI_API_KEY;
      if (!apiKey?.trim()) {
        throw new ProviderError("network", "GEMINI_API_KEY is not configured.");
      }
      this.client = new GoogleGenAI({ apiKey });
    }
    this.jsonMode =
      options.jsonMode ?? process.env.GEMINI_JSON_MODE?.trim().toLowerCase() === "true";
    this.thinkingLevel = options.thinkingLevel ?? ThinkingLevel.LOW;
  }

  async *stream(
    messages: ChatMessage[],
    options: LLMStreamOptions,
  ): AsyncGenerator<StreamChunk> {
    const systemParts: string[] = [];
    const contents: Content[] = [];

    for (const msg of messages) {
      if (msg.role === "system") {
        systemParts.push(msg.content);
      } else {
        contents.push({
          role: msg.role === "assistant" ? "model" : "user",
          parts: [{ text: msg.content }],
        });
      }
    }

    try {
      const responseStream = await this.client.models.generateContentStream({
        model: options.model,
        contents,
        config: {
          systemInstruction:
            systemParts.length > 0 ? systemParts.join("\n\n") : undefined,
          temperature:
            options.temperature !== null && options.temperature !== undefined
              ? options.temperature
              : 0.2,
          maxOutputTokens: options.maxOutputTokens,
          thinkingConfig: { thinkingLevel: this.thinkingLevel },
          ...(this.jsonMode ? { responseMimeType: "application/json" } : {}),
          abortSignal: options.signal,
        },
      });

      let lastUsage: StreamUsage | undefined;
      let lastFinishReason: StreamFinishReason | undefined;

      for await (const chunk of responseStream) {
        if (options.signal?.aborted) {
          throw options.signal.reason ?? new Error("Aborted");
        }

        if (chunk.promptFeedback?.blockReason) {
          lastFinishReason = "safety";
        }

        const textDelta = chunk.text ?? "";
        const rawFinish = chunk.candidates?.[0]?.finishReason;
        if (rawFinish) {
          lastFinishReason = mapGeminiFinishReason(String(rawFinish));
        }

        if (chunk.usageMetadata) {
          lastUsage = {
            promptTokens: chunk.usageMetadata.promptTokenCount ?? null,
            completionTokens: chunk.usageMetadata.candidatesTokenCount ?? null,
            thinkingTokens: chunk.usageMetadata.thoughtsTokenCount ?? null,
          };
        }

        // Yield even empty-text chunks (e.g., thought chunks) as liveness heartbeats
        yield { textDelta };
      }

      yield {
        textDelta: "",
        finishReason: lastFinishReason ?? "stop",
        usage: lastUsage ?? {
          promptTokens: null,
          completionTokens: null,
          thinkingTokens: null,
        },
      };
    } catch (err) {
      if (options.signal?.aborted) {
        throw err;
      }
      throw classifyGeminiError(err);
    }
  }
}
