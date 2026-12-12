import {
  MODEL_CATALOG,
  type ModelId,
  type ProviderKind,
  type PublicModelInfo,
} from "../../shared/models";

export type { ModelId, ProviderKind, PublicModelInfo };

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
  /** Null when the provider rejects a temperature parameter (e.g., Claude 5.5). */
  defaultTemperature: number | null;
  thinkingLevel: string | null;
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
  const entries = MODEL_CATALOG.map((spec) => {
    const modelName =
      (spec.envModelKey ? env[spec.envModelKey]?.trim() : undefined) ||
      spec.defaultModelName;
    const inputCostPer1M = parseEnvNumber(
      spec.envInputCostKey ? env[spec.envInputCostKey] : undefined,
      spec.defaultInputCostPer1M,
    );
    const outputCostPer1M = parseEnvNumber(
      spec.envOutputCostKey ? env[spec.envOutputCostKey] : undefined,
      spec.defaultOutputCostPer1M,
    );

    const config: ModelConfig = {
      id: spec.id,
      provider: spec.provider,
      modelName,
      displayName: spec.displayName,
      inputCostPer1M,
      outputCostPer1M,
      thinkingTokensIncludedInOutput: spec.thinkingTokensIncludedInOutput,
      defaultTemperature: spec.defaultTemperature,
      thinkingLevel: spec.thinkingLevel,
    };
    return [spec.id, config] as const;
  });

  return Object.fromEntries(entries) as Record<ModelId, ModelConfig>;
}

export function getPublicModels(
  env: NodeJS.ProcessEnv = process.env,
): PublicModelInfo[] {
  const configs = getModelConfigs(env);
  const geminiConfigured = Boolean(env.GEMINI_API_KEY?.trim());
  const anthropicConfigured = Boolean(env.ANTHROPIC_API_KEY?.trim());

  return MODEL_CATALOG.map((spec) => {
    const cfg = configs[spec.id];
    return {
      id: cfg.id,
      provider: cfg.provider,
      modelName: cfg.modelName,
      displayName: cfg.displayName,
      configured:
        cfg.provider === "gemini" ? geminiConfigured : anthropicConfigured,
    };
  });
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
