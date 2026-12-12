import type { Drawing } from "./schema";
import type { TaskCategory } from "./tasks";
import type { ValidationError } from "./validator";

export type BenchmarkModelId = string;

export interface BenchmarkModelMeta {
  modelName: string;
  displayName: string;
  temperature: number | null;
  thinkingLevel: string | null;
  inputCostPer1M: number;
  outputCostPer1M: number;
  thinkingTokensIncludedInOutput: boolean;
}

export interface BenchmarkRunMeta {
  type: "run_meta";
  runId: string;
  startedAt: string;
  promptVersion: string;
  jsonMode: "prompt" | "gemini_json_mode";
  runsPerTask: number;
  maxOutputTokens: number;
  models: Record<string, BenchmarkModelMeta>;
}

export interface BenchmarkAttemptLog {
  attempt: 1 | 2;
  rawOutput: string;
  finishReason?: string;
  strictJsonValid: boolean;
  schemaValid: boolean;
  constraintsValid: boolean;
  errors: ValidationError[];
  warnings: string[];
  ttfsMs: number | null;
  latencyMs: number;
  promptTokens: number | null;
  completionTokens: number | null;
  thinkingTokens: number | null;
  estimatedCostUsd: number | null;
}

export type BenchmarkFinalOutcome =
  | "pass_attempt_1"
  | "pass_attempt_2"
  | "failed"
  | "provider_error"
  | "aborted";

export interface BenchmarkTaskRecord {
  type: "task_result";
  taskId: string;
  category: TaskCategory;
  prompt: string;
  modelId: BenchmarkModelId;
  modelName: string;
  runIndex: number;
  providerError?: {
    attempt: 1 | 2;
    category: string;
    message: string;
    status?: number;
  };
  attempts: BenchmarkAttemptLog[];
  finalDrawing?: Drawing;
  finalOutcome: BenchmarkFinalOutcome;
  totalLatencyMs: number;
  totalTokens: number | null;
  estimatedCostUsd: number | null;
}

export type BlindVisualScore = 0 | 1 | 2;
export type BlindVisualScoresMap = Record<string, BlindVisualScore>;

export function makeVisualScoreKey(
  taskId: string,
  runIndex: number,
  modelId: BenchmarkModelId,
): string {
  return `${taskId}:${runIndex}:${modelId}`;
}

export interface ModelBenchmarkSummary {
  modelId: BenchmarkModelId;
  displayName: string;
  modelName: string;
  totalTasks: number;
  completedTasks: number;
  providerErrors: number;
  validatedSuccessCount: number;
  validatedSuccessRate: number | null;
  rawJsonAttempt1Rate: number | null;
  rawJsonFinalRate: number | null;
  schemaValidAttempt1Rate: number | null;
  schemaValidFinalRate: number | null;
  retriesInitiated: number;
  retryRecoveredCount: number;
  avgTtfsMs: number | null;
  medianLatencyMs: number | null;
  maxLatencyMs: number | null;
  totalTokens: number | null;
  totalCostUsd: number | null;
  tokensPerSec: number | null;
  blindVisualCount: number;
  blindVisualAvg: number | null;
}

export interface ParsedBenchmarkRun {
  meta: BenchmarkRunMeta;
  records: BenchmarkTaskRecord[];
}

export function parseBenchmarkJsonl(jsonlText: string): ParsedBenchmarkRun {
  const lines = jsonlText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  let meta: BenchmarkRunMeta | null = null;
  const records: BenchmarkTaskRecord[] = [];

  for (const line of lines) {
    const parsed = JSON.parse(line) as
      | BenchmarkRunMeta
      | BenchmarkTaskRecord
      | { type?: string };
    if (parsed.type === "run_meta") {
      meta = parsed as BenchmarkRunMeta;
    } else if (parsed.type === "task_result") {
      records.push(parsed as BenchmarkTaskRecord);
    }
  }

  if (!meta) {
    throw new Error("Benchmark JSONL is missing run_meta header.");
  }

  return { meta, records };
}

function computeMedian(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) {
    return sorted[mid]!;
  }
  return Math.round((sorted[mid - 1]! + sorted[mid]!) / 2);
}

function getAttemptBillableOutputTokens(
  attempt: BenchmarkAttemptLog,
  thinkingTokensIncludedInOutput: boolean,
): number | null {
  if (attempt.completionTokens === null) return null;
  if (thinkingTokensIncludedInOutput) {
    return attempt.completionTokens;
  }
  return attempt.completionTokens + (attempt.thinkingTokens ?? 0);
}

export function summarizeBenchmarkRun(
  meta: BenchmarkRunMeta,
  records: readonly BenchmarkTaskRecord[],
  visualScores: BlindVisualScoresMap = {},
): ModelBenchmarkSummary[] {
  const orderedIds: string[] = [...Object.keys(meta.models)];
  for (const r of records) {
    if (!orderedIds.includes(r.modelId)) {
      orderedIds.push(r.modelId);
    }
  }

  return orderedIds
    .filter((id) =>
      records.length > 0
        ? records.some((r) => r.modelId === id)
        : Boolean(meta.models[id]),
    )
    .map((modelId) => {
      const modelMeta: BenchmarkModelMeta = meta.models[modelId] ?? {
        modelName: modelId,
        displayName: modelId,
        temperature: null,
        thinkingLevel: null,
        inputCostPer1M: 0,
        outputCostPer1M: 0,
        thinkingTokensIncludedInOutput: false,
      };
      const modelRecords = records.filter((r) => r.modelId === modelId);
      const completed = modelRecords.filter(
        (r) => r.finalOutcome !== "provider_error" && r.finalOutcome !== "aborted",
      );
      const providerErrors = modelRecords.length - completed.length;

      const validatedSuccessCount = completed.filter(
        (r) =>
          r.finalOutcome === "pass_attempt_1" ||
          r.finalOutcome === "pass_attempt_2",
      ).length;

      const rawJsonA1 = completed.filter(
        (r) => r.attempts[0]?.strictJsonValid === true,
      ).length;
      const rawJsonFinal = completed.filter(
        (r) => r.attempts.at(-1)?.strictJsonValid === true,
      ).length;

      const schemaA1 = completed.filter(
        (r) =>
          r.attempts[0]?.strictJsonValid === true &&
          r.attempts[0]?.schemaValid === true,
      ).length;
      const schemaFinal = completed.filter((r) => {
        const last = r.attempts.at(-1);
        return last?.strictJsonValid === true && last?.schemaValid === true;
      }).length;

      const retriesInitiated = completed.filter(
        (r) => r.attempts.length === 2,
      ).length;
      const retryRecoveredCount = completed.filter(
        (r) => r.finalOutcome === "pass_attempt_2",
      ).length;

      const ttfsValues = completed
        .map((r) => r.attempts[0]?.ttfsMs)
        .filter((v): v is number => typeof v === "number");
      const avgTtfsMs =
        ttfsValues.length > 0
          ? Math.round(
              ttfsValues.reduce((sum, v) => sum + v, 0) / ttfsValues.length,
            )
          : null;

      const latencies = completed.map((r) => r.totalLatencyMs);
      const medianLatencyMs = computeMedian(latencies);
      const maxLatencyMs = latencies.length > 0 ? Math.max(...latencies) : null;

      let totalTokens: number | null = completed.length > 0 ? 0 : null;
      let totalCostUsd: number | null = completed.length > 0 ? 0 : null;
      let sumOutputTokens = 0;
      let sumAttemptLatencyMs = 0;
      let hasUnknownOutput = false;

      for (const rec of completed) {
        if (rec.totalTokens === null) {
          totalTokens = null;
        } else if (totalTokens !== null) {
          totalTokens += rec.totalTokens;
        }

        if (rec.estimatedCostUsd === null) {
          totalCostUsd = null;
        } else if (totalCostUsd !== null) {
          totalCostUsd += rec.estimatedCostUsd;
        }

        for (const att of rec.attempts) {
          const billableOut = getAttemptBillableOutputTokens(
            att,
            modelMeta.thinkingTokensIncludedInOutput,
          );
          if (billableOut === null) {
            hasUnknownOutput = true;
          } else {
            sumOutputTokens += billableOut;
          }
          sumAttemptLatencyMs += att.latencyMs;
        }
      }

      const tokensPerSec =
        !hasUnknownOutput && sumAttemptLatencyMs > 0 && completed.length > 0
          ? Math.round((sumOutputTokens / (sumAttemptLatencyMs / 1000)) * 10) / 10
          : null;

      const scoredValues: number[] = [];
      for (const rec of modelRecords) {
        const key = makeVisualScoreKey(rec.taskId, rec.runIndex, rec.modelId);
        const val = visualScores[key];
        if (val === 0 || val === 1 || val === 2) {
          scoredValues.push(val);
        }
      }

      const blindVisualAvg =
        scoredValues.length > 0
          ? Math.round(
              (scoredValues.reduce((a, b) => a + b, 0) / scoredValues.length) *
                100,
            ) / 100
          : null;

      const denom = completed.length;

      return {
        modelId,
        displayName: modelMeta.displayName,
        modelName: modelMeta.modelName,
        totalTasks: modelRecords.length,
        completedTasks: denom,
        providerErrors,
        validatedSuccessCount,
        validatedSuccessRate: denom > 0 ? validatedSuccessCount / denom : null,
        rawJsonAttempt1Rate: denom > 0 ? rawJsonA1 / denom : null,
        rawJsonFinalRate: denom > 0 ? rawJsonFinal / denom : null,
        schemaValidAttempt1Rate: denom > 0 ? schemaA1 / denom : null,
        schemaValidFinalRate: denom > 0 ? schemaFinal / denom : null,
        retriesInitiated,
        retryRecoveredCount,
        avgTtfsMs,
        medianLatencyMs,
        maxLatencyMs,
        totalTokens,
        totalCostUsd,
        tokensPerSec,
        blindVisualCount: scoredValues.length,
        blindVisualAvg,
      };
    });
}

function fmtPct(rate: number | null): string {
  if (rate === null) return "—";
  return `${Math.round(rate * 100)}%`;
}

function fmtTokens(tokens: number | null): string {
  if (tokens === null) return "n/a";
  if (tokens >= 1000) return `${(tokens / 1000).toFixed(1)}k tok`;
  return `${tokens} tok`;
}

function fmtCost(cost: number | null): string {
  if (cost === null) return "n/a";
  return `$${cost.toFixed(4)}`;
}

export function formatBenchmarkMarkdownTable(
  summaries: readonly ModelBenchmarkSummary[],
): string {
  const header =
    "| Model | Validated Task Success | Raw JSON (A1 / Final) | Schema-Valid (A1 / Final) | Retry Recovery | Avg TTFS (ms) | Median / Max Latency (ms) | Total Cost (Tokens, tok/s) | Blind Visual Avg (0–2) |";
  const divider =
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |";

  const rows = summaries.map((s) => {
    const modelCol = `${s.displayName} (\`${s.modelName}\`)`;
    const successCol =
      s.completedTasks > 0
        ? `${s.validatedSuccessCount}/${s.completedTasks} (${fmtPct(s.validatedSuccessRate)})`
        : "—";
    const rawCol = `${fmtPct(s.rawJsonAttempt1Rate)} / ${fmtPct(s.rawJsonFinalRate)}`;
    const schemaCol = `${fmtPct(s.schemaValidAttempt1Rate)} / ${fmtPct(s.schemaValidFinalRate)}`;
    const retryCol =
      s.retriesInitiated > 0
        ? `${s.retryRecoveredCount}/${s.retriesInitiated}`
        : "0/0";
    const ttfsCol = s.avgTtfsMs !== null ? `${s.avgTtfsMs}` : "—";
    const latencyCol =
      s.medianLatencyMs !== null && s.maxLatencyMs !== null
        ? `${s.medianLatencyMs} / ${s.maxLatencyMs}`
        : "—";
    const tpsStr = s.tokensPerSec !== null ? `${s.tokensPerSec} t/s` : "n/a t/s";
    const costCol = `${fmtCost(s.totalCostUsd)} (${fmtTokens(s.totalTokens)}, ${tpsStr})`;
    const blindCol =
      s.blindVisualAvg !== null
        ? `${s.blindVisualAvg.toFixed(2)}/2.0 (${s.blindVisualCount})`
        : "—/2.0";

    return `| ${modelCol} | ${successCol} | ${rawCol} | ${schemaCol} | ${retryCol} | ${ttfsCol} | ${latencyCol} | ${costCol} | ${blindCol} |`;
  });

  return [header, divider, ...rows].join("\n");
}
