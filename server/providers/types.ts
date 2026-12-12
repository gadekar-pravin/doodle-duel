export type ModelId = "gemini-3.8-flash" | "claude-haiku";
export type ProviderKind = "gemini" | "anthropic";

export interface ModelConfig {
  id: ModelId;
  provider: ProviderKind;
  modelName: string;
  displayName: string;
  inputCostPer1M: number;
  outputCostPer1M: number;
  /**
   * True when the provider's completionTokens already includes thinkingTokens
   * (Anthropic output_tokens is inclusive; Gemini candidatesTokenCount excludes thoughtsTokenCount).
   */
  thinkingTokensIncludedInOutput: boolean;
  /** Null when the provider rejects a temperature parameter (e.g., Claude Haiku 5.5). */
  defaultTemperature: number | null;
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface StreamUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  thinkingTokens?: number | null;
}

export type StreamFinishReason = "stop" | "length" | "safety" | "error";

export interface StreamChunk {
  textDelta: string;
  finishReason?: StreamFinishReason;
  usage?: StreamUsage;
}

export interface LLMStreamOptions {
  model: string;
  temperature?: number | null;
  maxOutputTokens: number;
  signal?: AbortSignal;
}

export interface LLMProvider {
  stream(
    messages: ChatMessage[],
    options: LLMStreamOptions,
  ): AsyncGenerator<StreamChunk>;
}

export type ProviderErrorCategory =
  | "timeout"
  | "rate_limit"
  | "safety"
  | "network";

export class ProviderError extends Error {
  readonly category: ProviderErrorCategory;
  readonly status?: number;
  readonly retryAfterMs?: number;

  constructor(
    category: ProviderErrorCategory,
    message: string,
    options?: { status?: number; retryAfterMs?: number; cause?: unknown },
  ) {
    super(message, { cause: options?.cause });
    this.name = "ProviderError";
    this.category = category;
    this.status = options?.status;
    this.retryAfterMs = options?.retryAfterMs;
  }
}

function parseEnvNumber(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

export function getModelConfigs(
  env: NodeJS.ProcessEnv = process.env,
): Record<ModelId, ModelConfig> {
  const geminiModel = env.GEMINI_MODEL?.trim() || "gemini-3.8-flash";
  const claudeModel = env.CLAUDE_MODEL?.trim() || "claude-haiku-5-5";

  return {
    "gemini-3.8-flash": {
      id: "gemini-3.8-flash",
      provider: "gemini",
      modelName: geminiModel,
      displayName: "Gemini 3.8 Flash",
      inputCostPer1M: parseEnvNumber(env.GEMINI_INPUT_COST_PER_1M, 0.75),
      outputCostPer1M: parseEnvNumber(env.GEMINI_OUTPUT_COST_PER_1M, 3.75),
      thinkingTokensIncludedInOutput: false,
      defaultTemperature: 0.2,
    },
    "claude-haiku": {
      id: "claude-haiku",
      provider: "anthropic",
      modelName: claudeModel,
      displayName: "Claude Haiku",
      inputCostPer1M: parseEnvNumber(env.CLAUDE_INPUT_COST_PER_1M, 1.0),
      outputCostPer1M: parseEnvNumber(env.CLAUDE_OUTPUT_COST_PER_1M, 5.0),
      thinkingTokensIncludedInOutput: true,
      defaultTemperature: null,
    },
  };
}

export function getBillableOutputTokens(
  model: Pick<ModelConfig, "thinkingTokensIncludedInOutput">,
  usage: StreamUsage,
): number | null {
  if (usage.completionTokens === null) return null;
  if (model.thinkingTokensIncludedInOutput) {
    return usage.completionTokens;
  }
  return usage.completionTokens + (usage.thinkingTokens ?? 0);
}

export function computeEstimatedCostUsd(
  model: Pick<
    ModelConfig,
    "inputCostPer1M" | "outputCostPer1M" | "thinkingTokensIncludedInOutput"
  >,
  usage: StreamUsage,
): number | null {
  if (usage.promptTokens === null) return null;
  const billableOutput = getBillableOutputTokens(model, usage);
  if (billableOutput === null) return null;

  return (
    (usage.promptTokens / 1_000_000) * model.inputCostPer1M +
    (billableOutput / 1_000_000) * model.outputCostPer1M
  );
}
