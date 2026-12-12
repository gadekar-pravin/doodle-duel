export type ProviderKind = "gemini" | "anthropic";

export const ALL_MODEL_IDS = [
  "gemini-3.8-flash",
  "gemini-4-hydrogen",
  "claude-haiku",
  "claude-sonnet-5-5",
] as const;

export type ModelId = (typeof ALL_MODEL_IDS)[number];

export interface ModelCatalogSpec {
  id: ModelId;
  provider: ProviderKind;
  defaultModelName: string;
  displayName: string;
  defaultInputCostPer1M: number;
  defaultOutputCostPer1M: number;
  thinkingTokensIncludedInOutput: boolean;
  defaultTemperature: number | null;
  thinkingLevel: string | null;
  envModelKey?: string;
  envInputCostKey?: string;
  envOutputCostKey?: string;
}

export interface PublicModelInfo {
  id: ModelId;
  provider: ProviderKind;
  modelName: string;
  displayName: string;
  configured: boolean;
}

export const MODEL_CATALOG: readonly ModelCatalogSpec[] = [
  {
    id: "gemini-3.8-flash",
    provider: "gemini",
    defaultModelName: "gemini-3.8-flash",
    displayName: "Gemini 3.8 Flash",
    defaultInputCostPer1M: 0.75,
    defaultOutputCostPer1M: 3.75,
    thinkingTokensIncludedInOutput: false,
    defaultTemperature: 0.2,
    thinkingLevel: "LOW",
    envModelKey: "GEMINI_MODEL",
    envInputCostKey: "GEMINI_INPUT_COST_PER_1M",
    envOutputCostKey: "GEMINI_OUTPUT_COST_PER_1M",
  },
  {
    id: "gemini-4-hydrogen",
    provider: "gemini",
    defaultModelName: "gemini-4-hydrogen",
    displayName: "Gemini 4 Hydrogen",
    defaultInputCostPer1M: 1.25,
    defaultOutputCostPer1M: 10.0,
    thinkingTokensIncludedInOutput: false,
    defaultTemperature: 0.2,
    thinkingLevel: "LOW",
    envModelKey: "GEMINI_HYDROGEN_MODEL",
    envInputCostKey: "GEMINI_HYDROGEN_INPUT_COST_PER_1M",
    envOutputCostKey: "GEMINI_HYDROGEN_OUTPUT_COST_PER_1M",
  },
  {
    id: "claude-haiku",
    provider: "anthropic",
    defaultModelName: "claude-haiku-5-5",
    displayName: "Claude Haiku 5.5",
    defaultInputCostPer1M: 1.0,
    defaultOutputCostPer1M: 5.0,
    thinkingTokensIncludedInOutput: true,
    defaultTemperature: null,
    thinkingLevel: null,
    envModelKey: "CLAUDE_MODEL",
    envInputCostKey: "CLAUDE_INPUT_COST_PER_1M",
    envOutputCostKey: "CLAUDE_OUTPUT_COST_PER_1M",
  },
  {
    id: "claude-sonnet-5-5",
    provider: "anthropic",
    defaultModelName: "claude-sonnet-5-5",
    displayName: "Claude Sonnet 5.5",
    defaultInputCostPer1M: 3.0,
    defaultOutputCostPer1M: 15.0,
    thinkingTokensIncludedInOutput: true,
    defaultTemperature: null,
    thinkingLevel: null,
    envModelKey: "CLAUDE_SONNET_MODEL",
    envInputCostKey: "CLAUDE_SONNET_INPUT_COST_PER_1M",
    envOutputCostKey: "CLAUDE_SONNET_OUTPUT_COST_PER_1M",
  },
] as const;

export function isKnownModelId(value: string): value is ModelId {
  return (ALL_MODEL_IDS as readonly string[]).includes(value);
}

export function getModelCatalogSpec(id: string): ModelCatalogSpec | undefined {
  return MODEL_CATALOG.find((m) => m.id === id);
}

/**
 * Uniformly picks two distinct items from `items` (all ordered pairs equally likely).
 */
export function pickRandomDistinctPair<T>(
  items: readonly T[],
  rng: () => number = Math.random,
): [T, T] {
  if (items.length < 2) {
    throw new Error("Need at least 2 items to pick a distinct pair.");
  }
  const firstIdx = Math.floor(rng() * items.length);
  let secondIdx = Math.floor(rng() * (items.length - 1));
  if (secondIdx >= firstIdx) {
    secondIdx += 1;
  }
  return [items[firstIdx]!, items[secondIdx]!];
}
