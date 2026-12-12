import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  formatBenchmarkMarkdownTable,
  summarizeBenchmarkRun,
  type BenchmarkAttemptLog,
  type BenchmarkModelId,
  type BenchmarkRunMeta,
  type BenchmarkTaskRecord,
} from "../shared/benchmark";
import { BASELINE_TASKS, type BaselineTask } from "../shared/tasks";
import {
  DEFAULT_MAX_OUTPUT_TOKENS,
  runDrawWithRetry,
  type DrawRunResult,
} from "../server/draw-runner";
import { PROMPT_VERSION } from "../server/prompts";
import { AnthropicProvider } from "../server/providers/anthropic";
import { GeminiProvider } from "../server/providers/gemini";
import {
  getModelConfigs,
  type LLMProvider,
  type ModelConfig,
} from "../server/providers/types";

const RESULTS_DIR = fileURLToPath(new URL("./results", import.meta.url));
const MAX_TRANSPORT_BACKOFF_RETRIES = 3;

interface CliOptions {
  runs: number;
  taskFilter?: Set<string>;
  modelFilter?: BenchmarkModelId[];
  delayMs: number;
}

function parseCliArgs(argv: readonly string[]): CliOptions {
  let runs = 1;
  let taskFilter: Set<string> | undefined;
  let modelFilter: BenchmarkModelId[] | undefined;
  let delayMs = 1200;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--runs" && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (!Number.isInteger(parsed) || parsed < 1 || parsed > 20) {
        throw new Error("--runs must be an integer between 1 and 20.");
      }
      runs = parsed;
    } else if (arg === "--tasks" && argv[i + 1]) {
      taskFilter = new Set(
        argv[++i]!
          .split(",")
          .map((s) => s.trim().toUpperCase())
          .filter(Boolean),
      );
    } else if (arg === "--models" && argv[i + 1]) {
      const requested = argv[++i]!
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const valid: BenchmarkModelId[] = [];
      for (const m of requested) {
        if (m === "gemini-3.8-flash" || m === "claude-haiku") {
          valid.push(m);
        } else {
          throw new Error(
            `Unknown model "${m}". Expected gemini-3.8-flash or claude-haiku.`,
          );
        }
      }
      modelFilter = valid;
    } else if (arg === "--delay-ms" && argv[i + 1]) {
      const parsed = Number(argv[++i]);
      if (!Number.isFinite(parsed) || parsed < 0) {
        throw new Error("--delay-ms must be a non-negative number.");
      }
      delayMs = parsed;
    }
  }

  return { runs, taskFilter, modelFilter, delayMs };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeRunId(date = new Date()): string {
  return date.toISOString().replaceAll(":", "-").replace(/\.\d{3}Z$/, "Z");
}

function toTaskRecord(
  task: BaselineTask,
  runIndex: number,
  result: DrawRunResult,
): BenchmarkTaskRecord {
  const attempts: BenchmarkAttemptLog[] = result.attempts.map((a) => ({
    attempt: a.attempt,
    rawOutput: a.rawOutput,
    finishReason: a.finishReason,
    strictJsonValid: a.strictJsonValid,
    schemaValid: a.schemaValid,
    constraintsValid: a.constraintsValid,
    errors: a.errors,
    warnings: a.warnings,
    ttfsMs: a.metrics.ttfsMs,
    latencyMs: a.metrics.latencyMs,
    promptTokens: a.metrics.promptTokens,
    completionTokens: a.metrics.completionTokens,
    thinkingTokens: a.metrics.thinkingTokens,
    estimatedCostUsd: a.metrics.estimatedCostUsd,
  }));

  return {
    type: "task_result",
    taskId: task.id,
    category: task.category,
    prompt: task.prompt,
    modelId: result.modelId,
    modelName: result.modelName,
    runIndex,
    ...(result.providerError
      ? {
          providerError: {
            attempt: result.providerError.attempt,
            category: result.providerError.category,
            message: result.providerError.message,
            status: result.providerError.status,
          },
        }
      : {}),
    attempts,
    ...(result.finalDrawing ? { finalDrawing: result.finalDrawing } : {}),
    finalOutcome: result.finalOutcome,
    totalLatencyMs: result.totalLatencyMs,
    totalTokens: result.totalTokens,
    estimatedCostUsd: result.estimatedCostUsd,
  };
}

async function runTaskWithRateLimitBackoff(options: {
  runId: string;
  task: BaselineTask;
  runIndex: number;
  modelConfig: ModelConfig;
  provider: LLMProvider;
}): Promise<DrawRunResult> {
  for (let transportTry = 0; ; transportTry++) {
    const result = await runDrawWithRetry({
      duelId: `${options.runId}-${options.task.id}-r${options.runIndex}-${options.modelConfig.id}`,
      modelConfig: options.modelConfig,
      provider: options.provider,
      prompt: options.task.prompt,
      constraints: options.task.constraints,
      maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
    });

    if (
      result.finalOutcome === "provider_error" &&
      result.providerError?.category === "rate_limit" &&
      result.attempts.length === 0 &&
      transportTry < MAX_TRANSPORT_BACKOFF_RETRIES
    ) {
      const backoffMs =
        result.providerError.retryAfterMs ?? 2000 * 2 ** transportTry;
      console.log(
        `  [rate_limit] ${options.task.id} ${options.modelConfig.id} — backing off ${backoffMs}ms (retry ${transportTry + 1}/${MAX_TRANSPORT_BACKOFF_RETRIES})`,
      );
      await sleep(backoffMs);
      continue;
    }

    return result;
  }
}

async function main() {
  const cli = parseCliArgs(process.argv.slice(2));
  const modelConfigs = getModelConfigs(process.env);
  const selectedModels: BenchmarkModelId[] = cli.modelFilter ?? [
    "gemini-3.8-flash",
    "claude-haiku",
  ];
  const selectedTasks = cli.taskFilter
    ? BASELINE_TASKS.filter((t) => cli.taskFilter!.has(t.id))
    : [...BASELINE_TASKS];

  if (selectedTasks.length === 0) {
    throw new Error("No baseline tasks matched --tasks filter.");
  }

  const providers: Partial<Record<BenchmarkModelId, LLMProvider>> = {};
  if (selectedModels.includes("gemini-3.8-flash")) {
    providers["gemini-3.8-flash"] = new GeminiProvider();
  }
  if (selectedModels.includes("claude-haiku")) {
    providers["claude-haiku"] = new AnthropicProvider();
  }

  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const runId = makeRunId();
  const outPath = path.join(RESULTS_DIR, `${runId}.jsonl`);
  const geminiJsonMode =
    process.env.GEMINI_JSON_MODE?.trim().toLowerCase() === "true";

  const meta: BenchmarkRunMeta = {
    type: "run_meta",
    runId,
    startedAt: new Date().toISOString(),
    promptVersion: PROMPT_VERSION,
    jsonMode: geminiJsonMode ? "gemini_json_mode" : "prompt",
    runsPerTask: cli.runs,
    maxOutputTokens: DEFAULT_MAX_OUTPUT_TOKENS,
    models: {
      "gemini-3.8-flash": {
        modelName: modelConfigs["gemini-3.8-flash"].modelName,
        displayName: modelConfigs["gemini-3.8-flash"].displayName,
        temperature: modelConfigs["gemini-3.8-flash"].defaultTemperature,
        thinkingLevel: "LOW",
        inputCostPer1M: modelConfigs["gemini-3.8-flash"].inputCostPer1M,
        outputCostPer1M: modelConfigs["gemini-3.8-flash"].outputCostPer1M,
        thinkingTokensIncludedInOutput:
          modelConfigs["gemini-3.8-flash"].thinkingTokensIncludedInOutput,
      },
      "claude-haiku": {
        modelName: modelConfigs["claude-haiku"].modelName,
        displayName: modelConfigs["claude-haiku"].displayName,
        temperature: modelConfigs["claude-haiku"].defaultTemperature,
        thinkingLevel: null,
        inputCostPer1M: modelConfigs["claude-haiku"].inputCostPer1M,
        outputCostPer1M: modelConfigs["claude-haiku"].outputCostPer1M,
        thinkingTokensIncludedInOutput:
          modelConfigs["claude-haiku"].thinkingTokensIncludedInOutput,
      },
    },
  };

  fs.writeFileSync(outPath, `${JSON.stringify(meta)}\n`, "utf-8");

  const totalJobs = selectedModels.length * selectedTasks.length * cli.runs;
  let completedJobs = 0;
  const records: BenchmarkTaskRecord[] = [];

  console.log(
    `Starting Doodle Duel benchmark (${runId}): ${selectedTasks.length} tasks × ${selectedModels.length} models × ${cli.runs} run(s) = ${totalJobs} jobs`,
  );
  console.log(`Output JSONL: ${outPath}\n`);

  for (const modelId of selectedModels) {
    const modelConfig = modelConfigs[modelId];
    const provider = providers[modelId]!;

    for (let runIndex = 1; runIndex <= cli.runs; runIndex++) {
      for (const task of selectedTasks) {
        completedJobs++;
        const result = await runTaskWithRateLimitBackoff({
          runId,
          task,
          runIndex,
          modelConfig,
          provider,
        });

        const record = toTaskRecord(task, runIndex, result);
        records.push(record);
        fs.appendFileSync(outPath, `${JSON.stringify(record)}\n`, "utf-8");

        const shapes = record.finalDrawing?.shapes.length ?? 0;
        const costStr =
          record.estimatedCostUsd !== null
            ? `$${record.estimatedCostUsd.toFixed(4)}`
            : "n/a";
        const errHint =
          record.finalOutcome === "failed"
            ? ` | ${record.attempts.at(-1)?.errors[0]?.path ?? ""}: ${record.attempts.at(-1)?.errors[0]?.message ?? ""}`
            : record.providerError
              ? ` | [${record.providerError.category}] ${record.providerError.message}`
              : "";

        console.log(
          `[${completedJobs}/${totalJobs}] ${task.id} ${modelId} (r${runIndex}) -> ${record.finalOutcome} (${shapes} shapes, ${record.totalLatencyMs}ms, ${costStr})${errHint}`,
        );

        if (completedJobs < totalJobs && cli.delayMs > 0) {
          await sleep(cli.delayMs);
        }
      }
    }
  }

  const summaries = summarizeBenchmarkRun(meta, records);
  const markdown = formatBenchmarkMarkdownTable(summaries);

  console.log("\n=== Benchmark Summary ===\n");
  console.log(markdown);
  console.log(`\nSaved run log to ${outPath}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
