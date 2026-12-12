import { IncrementalDrawingParser } from "../shared/incremental-parser";
import type { Drawing, Shape } from "../shared/schema";
import type { TaskConstraints } from "../shared/tasks";
import {
  validateDrawingResponse,
  type ValidationDiagnostics,
  type ValidationError,
} from "../shared/validator";
import { buildAttempt1Messages, buildAttempt2Messages } from "./prompts";
import {
  ProviderError,
  computeEstimatedCostUsd,
  getBillableOutputTokens,
  type ChatMessage,
  type LLMProvider,
  type ModelConfig,
  type ModelId,
  type ProviderErrorCategory,
  type StreamChunk,
  type StreamFinishReason,
  type StreamUsage,
} from "./providers/types";

export const DEFAULT_FIRST_TOKEN_TIMEOUT_MS = 15_000;
export const DEFAULT_ATTEMPT_TOTAL_TIMEOUT_MS = 60_000;
export const DEFAULT_MAX_OUTPUT_TOKENS = 4096;
export const MAX_VALIDATION_ATTEMPTS = 2;

export interface PreviewShapeEntry {
  index: number;
  shape: Shape;
}

export interface AttemptMetrics {
  ttfsMs: number | null;
  latencyMs: number;
  promptTokens: number | null;
  completionTokens: number | null;
  thinkingTokens: number | null;
  estimatedCostUsd: number | null;
}

export interface AttemptRecord {
  attempt: 1 | 2;
  rawOutput: string;
  finishReason?: StreamFinishReason;
  strictJsonValid: boolean;
  schemaValid: boolean;
  constraintsValid: boolean;
  errors: ValidationError[];
  warnings: string[];
  diagnostics?: ValidationDiagnostics;
  previewShapes: PreviewShapeEntry[];
  metrics: AttemptMetrics;
}

export type DrawFinalOutcome =
  | "pass_attempt_1"
  | "pass_attempt_2"
  | "failed"
  | "provider_error"
  | "aborted";

export type DrawStreamEvent =
  | {
      type: "attempt_start";
      duelId: string;
      modelId: ModelId;
      attempt: 1 | 2;
      startedAt: string;
    }
  | {
      type: "token";
      duelId: string;
      modelId: ModelId;
      attempt: 1 | 2;
      delta: string;
    }
  | {
      type: "background";
      duelId: string;
      modelId: ModelId;
      attempt: 1 | 2;
      color: string;
    }
  | {
      type: "shape_preview";
      duelId: string;
      modelId: ModelId;
      attempt: 1 | 2;
      index: number;
      shape: Shape;
    }
  | {
      type: "attempt_complete";
      duelId: string;
      modelId: ModelId;
      attempt: 1 | 2;
      status: "valid" | "validation_failed";
      willRetry: boolean;
      drawing?: Drawing;
      previewShapes?: PreviewShapeEntry[];
      errors?: ValidationError[];
      warnings?: string[];
      rawOutput: string;
      metrics: AttemptMetrics;
    }
  | {
      type: "provider_error";
      duelId: string;
      modelId: ModelId;
      attempt: 1 | 2;
      category: ProviderErrorCategory;
      message: string;
    };

export interface DrawRunResult {
  duelId: string;
  modelId: ModelId;
  modelName: string;
  finalOutcome: DrawFinalOutcome;
  attempts: AttemptRecord[];
  finalDrawing?: Drawing;
  providerError?: {
    attempt: 1 | 2;
    category: ProviderErrorCategory;
    message: string;
    status?: number;
    retryAfterMs?: number;
  };
  totalLatencyMs: number;
  totalTokens: number | null;
  estimatedCostUsd: number | null;
}

export interface RunDrawOptions {
  duelId: string;
  modelConfig: ModelConfig;
  provider: LLMProvider;
  prompt: string;
  constraints: TaskConstraints;
  signal?: AbortSignal;
  temperature?: number | null;
  maxOutputTokens?: number;
  timeouts?: {
    firstTokenMs?: number;
    attemptTotalMs?: number;
  };
  onEvent?: (event: DrawStreamEvent) => void | Promise<void>;
}

class TimeoutAbortReason extends Error {
  readonly kind: "first_token" | "attempt_total";
  constructor(kind: "first_token" | "attempt_total", timeoutMs: number) {
    super(
      kind === "first_token"
        ? `Timed out waiting for first token after ${timeoutMs}ms`
        : `Attempt timed out after ${timeoutMs}ms`,
    );
    this.kind = kind;
  }
}

class ClientAbortReason extends Error {
  constructor() {
    super("Client disconnected");
  }
}

function nextWithAbort<T>(
  iterator: AsyncIterator<T>,
  signal: AbortSignal,
): Promise<IteratorResult<T>> {
  if (signal.aborted) {
    return Promise.reject(signal.reason ?? new Error("Aborted"));
  }

  return new Promise<IteratorResult<T>>((resolve, reject) => {
    const onAbort = () => {
      reject(signal.reason ?? new Error("Aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });

    iterator.next().then(
      (result) => {
        signal.removeEventListener("abort", onAbort);
        resolve(result);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

function summarizeTotals(
  modelConfig: ModelConfig,
  attempts: readonly AttemptRecord[],
): { totalTokens: number | null; estimatedCostUsd: number | null } {
  if (attempts.length === 0) {
    return { totalTokens: null, estimatedCostUsd: null };
  }

  let totalTokens = 0;
  let hasUnknownTokens = false;
  let totalCost = 0;
  let hasUnknownCost = false;

  for (const attempt of attempts) {
    const { promptTokens, completionTokens, thinkingTokens, estimatedCostUsd } =
      attempt.metrics;

    const billableOutput = getBillableOutputTokens(modelConfig, {
      promptTokens,
      completionTokens,
      thinkingTokens,
    });

    if (promptTokens === null || billableOutput === null) {
      hasUnknownTokens = true;
    } else {
      totalTokens += promptTokens + billableOutput;
    }

    if (estimatedCostUsd === null) {
      hasUnknownCost = true;
    } else {
      totalCost += estimatedCostUsd;
    }
  }

  return {
    totalTokens: hasUnknownTokens ? null : totalTokens,
    estimatedCostUsd: hasUnknownCost ? null : totalCost,
  };
}

export async function runDrawWithRetry(
  options: RunDrawOptions,
): Promise<DrawRunResult> {
  const {
    duelId,
    modelConfig,
    provider,
    prompt,
    constraints,
    signal: parentSignal,
    onEvent,
  } = options;

  const firstTokenMs =
    options.timeouts?.firstTokenMs ?? DEFAULT_FIRST_TOKEN_TIMEOUT_MS;
  const attemptTotalMs =
    options.timeouts?.attemptTotalMs ?? DEFAULT_ATTEMPT_TOTAL_TIMEOUT_MS;
  const maxOutputTokens =
    options.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
  const temperature =
    options.temperature !== undefined
      ? options.temperature
      : modelConfig.defaultTemperature;

  const runStart = performance.now();
  const attempts: AttemptRecord[] = [];

  const emit = async (event: DrawStreamEvent): Promise<void> => {
    if (parentSignal?.aborted) return;
    try {
      await onEvent?.(event);
    } catch {
      // Best-effort event sink; never abort validation/result accounting on sink errors
    }
  };

  let messages: ChatMessage[] = buildAttempt1Messages(prompt, constraints);

  for (
    let attemptNum = 1 as 1 | 2;
    attemptNum <= MAX_VALIDATION_ATTEMPTS;
    attemptNum = (attemptNum + 1) as 1 | 2
  ) {
    if (parentSignal?.aborted) {
      const totals = summarizeTotals(modelConfig, attempts);
      return {
        duelId,
        modelId: modelConfig.id,
        modelName: modelConfig.modelName,
        finalOutcome: "aborted",
        attempts,
        totalLatencyMs: Math.round(performance.now() - runStart),
        ...totals,
      };
    }

    const attemptStart = performance.now();
    await emit({
      type: "attempt_start",
      duelId,
      modelId: modelConfig.id,
      attempt: attemptNum,
      startedAt: new Date().toISOString(),
    });

    const attemptController = new AbortController();
    const onParentAbort = () => {
      attemptController.abort(new ClientAbortReason());
    };
    if (parentSignal) {
      if (parentSignal.aborted) {
        onParentAbort();
      } else {
        parentSignal.addEventListener("abort", onParentAbort, { once: true });
      }
    }

    let firstTokenTimer: ReturnType<typeof setTimeout> | undefined;
    let attemptTotalTimer: ReturnType<typeof setTimeout> | undefined;

    const clearTimers = () => {
      if (firstTokenTimer !== undefined) {
        clearTimeout(firstTokenTimer);
        firstTokenTimer = undefined;
      }
      if (attemptTotalTimer !== undefined) {
        clearTimeout(attemptTotalTimer);
        attemptTotalTimer = undefined;
      }
    };

    firstTokenTimer = setTimeout(() => {
      attemptController.abort(new TimeoutAbortReason("first_token", firstTokenMs));
    }, firstTokenMs);

    attemptTotalTimer = setTimeout(() => {
      attemptController.abort(
        new TimeoutAbortReason("attempt_total", attemptTotalMs),
      );
    }, attemptTotalMs);

    const parser = new IncrementalDrawingParser();
    const streamedPreviews: PreviewShapeEntry[] = [];
    let rawOutput = "";
    let ttfsMs: number | null = null;
    let finishReason: StreamFinishReason | undefined;
    let usage: StreamUsage = {
      promptTokens: null,
      completionTokens: null,
      thinkingTokens: null,
    };

    let iterator: AsyncIterator<StreamChunk> | undefined;

    try {
      const stream = provider.stream(messages, {
        model: modelConfig.modelName,
        temperature,
        maxOutputTokens,
        signal: attemptController.signal,
      });
      iterator = stream[Symbol.asyncIterator]();

      while (true) {
        const step = await nextWithAbort(iterator, attemptController.signal);
        if (step.done) break;

        // Clear first-token liveness timer on any upstream chunk (including thinking heartbeats)
        if (firstTokenTimer !== undefined) {
          clearTimeout(firstTokenTimer);
          firstTokenTimer = undefined;
        }

        const chunk = step.value;
        if (chunk.usage) {
          usage = {
            promptTokens: chunk.usage.promptTokens,
            completionTokens: chunk.usage.completionTokens,
            thinkingTokens: chunk.usage.thinkingTokens ?? null,
          };
        }
        if (chunk.finishReason) {
          finishReason = chunk.finishReason;
        }

        if (chunk.textDelta.length > 0) {
          rawOutput += chunk.textDelta;
          await emit({
            type: "token",
            duelId,
            modelId: modelConfig.id,
            attempt: attemptNum,
            delta: chunk.textDelta,
          });

          const parsedEvents = parser.push(chunk.textDelta);
          for (const ev of parsedEvents) {
            if (ev.type === "background") {
              await emit({
                type: "background",
                duelId,
                modelId: modelConfig.id,
                attempt: attemptNum,
                color: ev.color,
              });
            } else if (ev.type === "shape_preview") {
              if (ttfsMs === null) {
                ttfsMs = Math.round(performance.now() - attemptStart);
              }
              streamedPreviews.push({ index: ev.index, shape: ev.shape });
              await emit({
                type: "shape_preview",
                duelId,
                modelId: modelConfig.id,
                attempt: attemptNum,
                index: ev.index,
                shape: ev.shape,
              });
            }
            // Note: parser "title" event is intentionally not forwarded as SSE (SPEC §4.4).
          }
        }
      }
    } catch (err) {
      clearTimers();
      parentSignal?.removeEventListener("abort", onParentAbort);
      // Best-effort cleanup if the underlying generator is still open
      if (iterator && typeof iterator.return === "function") {
        void iterator.return().catch(() => {});
      }

      if (
        parentSignal?.aborted ||
        attemptController.signal.reason instanceof ClientAbortReason
      ) {
        const totals = summarizeTotals(modelConfig, attempts);
        return {
          duelId,
          modelId: modelConfig.id,
          modelName: modelConfig.modelName,
          finalOutcome: "aborted",
          attempts,
          totalLatencyMs: Math.round(performance.now() - runStart),
          ...totals,
        };
      }

      let providerErr: ProviderError;
      if (attemptController.signal.reason instanceof TimeoutAbortReason) {
        providerErr = new ProviderError(
          "timeout",
          attemptController.signal.reason.message,
        );
      } else if (err instanceof ProviderError) {
        providerErr = err;
      } else {
        providerErr = new ProviderError(
          "network",
          err instanceof Error ? err.message : String(err),
          { cause: err },
        );
      }

      await emit({
        type: "provider_error",
        duelId,
        modelId: modelConfig.id,
        attempt: attemptNum,
        category: providerErr.category,
        message: providerErr.message,
      });

      const totals = summarizeTotals(modelConfig, attempts);
      return {
        duelId,
        modelId: modelConfig.id,
        modelName: modelConfig.modelName,
        finalOutcome: "provider_error",
        attempts,
        providerError: {
          attempt: attemptNum,
          category: providerErr.category,
          message: providerErr.message,
          status: providerErr.status,
          retryAfterMs: providerErr.retryAfterMs,
        },
        totalLatencyMs: Math.round(performance.now() - runStart),
        ...totals,
      };
    } finally {
      clearTimers();
      parentSignal?.removeEventListener("abort", onParentAbort);
    }

    // Safety or explicit provider error finish reasons are classified as provider errors
    // (do not consume the validation retry)
    if (finishReason === "safety" || finishReason === "error") {
      const category: ProviderErrorCategory =
        finishReason === "safety" ? "safety" : "network";
      const errMsg =
        finishReason === "safety"
          ? "Model refused or blocked output due to safety policy."
          : "Provider terminated stream with an error finish reason.";
      await emit({
        type: "provider_error",
        duelId,
        modelId: modelConfig.id,
        attempt: attemptNum,
        category,
        message: errMsg,
      });
      const totals = summarizeTotals(modelConfig, attempts);
      return {
        duelId,
        modelId: modelConfig.id,
        modelName: modelConfig.modelName,
        finalOutcome: "provider_error",
        attempts,
        providerError: {
          attempt: attemptNum,
          category,
          message: errMsg,
        },
        totalLatencyMs: Math.round(performance.now() - runStart),
        ...totals,
      };
    }

    const latencyMs = Math.round(performance.now() - attemptStart);
    const estimatedCostUsd = computeEstimatedCostUsd(modelConfig, usage);
    const metrics: AttemptMetrics = {
      ttfsMs,
      latencyMs,
      promptTokens: usage.promptTokens,
      completionTokens: usage.completionTokens,
      thinkingTokens: usage.thinkingTokens ?? null,
      estimatedCostUsd,
    };

    const validation = validateDrawingResponse(rawOutput, {
      constraints,
      finishReason,
    });

    const retainedPreviews: PreviewShapeEntry[] = validation.drawing
      ? validation.drawing.shapes.map((shape, index) => ({ index, shape }))
      : streamedPreviews;

    const record: AttemptRecord = {
      attempt: attemptNum,
      rawOutput,
      finishReason,
      strictJsonValid: validation.strictJsonValid,
      schemaValid: validation.schemaValid,
      constraintsValid: validation.constraintsValid,
      errors: validation.errors,
      warnings: validation.warnings,
      diagnostics: validation.diagnostics,
      previewShapes: retainedPreviews,
      metrics,
    };
    attempts.push(record);

    if (validation.valid && validation.drawing) {
      await emit({
        type: "attempt_complete",
        duelId,
        modelId: modelConfig.id,
        attempt: attemptNum,
        status: "valid",
        willRetry: false,
        drawing: validation.drawing,
        warnings: validation.warnings,
        rawOutput,
        metrics,
      });

      const totals = summarizeTotals(modelConfig, attempts);
      return {
        duelId,
        modelId: modelConfig.id,
        modelName: modelConfig.modelName,
        finalOutcome: attemptNum === 1 ? "pass_attempt_1" : "pass_attempt_2",
        attempts,
        finalDrawing: validation.drawing,
        totalLatencyMs: Math.round(performance.now() - runStart),
        ...totals,
      };
    }

    const willRetry = attemptNum < MAX_VALIDATION_ATTEMPTS;
    await emit({
      type: "attempt_complete",
      duelId,
      modelId: modelConfig.id,
      attempt: attemptNum,
      status: "validation_failed",
      willRetry,
      previewShapes: retainedPreviews,
      errors: validation.errors,
      warnings: validation.warnings,
      rawOutput,
      metrics,
    });

    if (willRetry) {
      messages = buildAttempt2Messages(
        prompt,
        constraints,
        rawOutput,
        validation.errors,
      );
    }
  }

  const totals = summarizeTotals(modelConfig, attempts);
  return {
    duelId,
    modelId: modelConfig.id,
    modelName: modelConfig.modelName,
    finalOutcome: "failed",
    attempts,
    totalLatencyMs: Math.round(performance.now() - runStart),
    ...totals,
  };
}
