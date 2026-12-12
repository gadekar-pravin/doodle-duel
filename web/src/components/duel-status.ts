import { getModelCatalogSpec } from "../../../shared/models";
import type {
  AttemptSnapshot,
  ModelStreamState,
  StreamStatus,
} from "../hooks/useDrawStream";

export type Corner = "a" | "b";

export const CORNER_TEXT: Record<Corner, string> = {
  a: "text-corner-a",
  b: "text-corner-b",
};
export const CORNER_BG: Record<Corner, string> = {
  a: "bg-corner-a",
  b: "bg-corner-b",
};
export const CORNER_BORDER: Record<Corner, string> = {
  a: "border-corner-a",
  b: "border-corner-b",
};
export const CORNER_OUTLINE: Record<Corner, string> = {
  a: "outline-corner-a",
  b: "outline-corner-b",
};
export const CORNER_ACCENT: Record<Corner, string> = {
  a: "accent-corner-a",
  b: "accent-corner-b",
};

export function isStreamActive(status: StreamStatus): boolean {
  return status === "streaming_1" || status === "retrying_2";
}

export function isStreamDone(status: StreamStatus): boolean {
  return (
    status === "pass_attempt_1" ||
    status === "pass_attempt_2" ||
    status === "failed" ||
    status === "provider_error" ||
    status === "stopped"
  );
}

export interface StatusChip {
  label: string;
  /** Tailwind background class for the status dot. */
  dot: string;
  pulsing: boolean;
}

export function describeStatus(status: StreamStatus, corner: Corner): StatusChip {
  switch (status) {
    case "streaming_1":
      return { label: "Streaming attempt 1", dot: CORNER_BG[corner], pulsing: true };
    case "retrying_2":
      return { label: "Attempt 1 failed · retrying", dot: "bg-coral", pulsing: true };
    case "pass_attempt_1":
      return { label: "Attempt 1 valid", dot: "bg-ok", pulsing: false };
    case "pass_attempt_2":
      return { label: "Recovered on attempt 2", dot: "bg-ok", pulsing: false };
    case "failed":
      return { label: "Failed after 2 attempts", dot: "bg-coral", pulsing: false };
    case "provider_error":
      return { label: "Provider error", dot: "bg-coral", pulsing: false };
    case "stopped":
      return { label: "Stopped", dot: "bg-muted", pulsing: false };
    case "idle":
    default:
      return { label: "Ready", dot: "bg-muted", pulsing: false };
  }
}

export interface TapeStats {
  ttfsMs: number | null;
  totalMs: number | null;
  attempts: number | null;
  shapes: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  tokensPerSec: number | null;
  costUsd: number | null;
}

function sumOrNull(values: (number | null)[]): number | null {
  if (values.length === 0 || values.some((v) => v === null)) return null;
  return values.reduce<number>((acc, v) => acc + (v ?? 0), 0);
}

/**
 * Per-slot numbers for the "Tale of the tape". Token and cost totals add up
 * every completed attempt; output tokens are billable output (thinking tokens
 * added only for providers that report them separately). Missing provider
 * counts stay null rather than being treated as 0.
 */
export function computeTapeStats(
  stream: ModelStreamState,
  modelId: string,
): TapeStats {
  const attempts = [stream.attempt1, stream.attempt2].filter(
    (a): a is AttemptSnapshot => a !== null,
  );
  const latest = stream.attempt2 ?? stream.attempt1;
  const thinkingIncluded =
    getModelCatalogSpec(modelId)?.thinkingTokensIncludedInOutput ?? false;
  // Stopped or errored mid-attempt: that attempt has no snapshot, so totals are unknown
  const interrupted =
    stream.status !== "idle" &&
    !isStreamActive(stream.status) &&
    (stream.currentAttempt === 2 ? stream.attempt2 : stream.attempt1) === null;

  const tokensOut = sumOrNull(
    attempts.map((a) => {
      const { completionTokens, thinkingTokens } = a.metrics;
      if (completionTokens === null) return null;
      return thinkingIncluded
        ? completionTokens
        : completionTokens + (thinkingTokens ?? 0);
    }),
  );
  const attemptLatencyMs = attempts.reduce((acc, a) => acc + a.metrics.latencyMs, 0);

  let shapes: number | null = null;
  if (isStreamActive(stream.status) || interrupted) {
    shapes = stream.livePreviewShapes.length;
  } else if (latest) {
    shapes = latest.drawing?.shapes.length ?? latest.previewShapes.length;
  }

  return {
    ttfsMs: stream.attempt1?.metrics.ttfsMs ?? null,
    totalMs:
      interrupted
        ? null
        : (stream.totalLatencyMs ?? (attempts.length > 0 ? attemptLatencyMs : null)),
    attempts:
      stream.status === "idle"
        ? null
        : stream.attempt2 !== null || stream.currentAttempt === 2
          ? 2
          : 1,
    shapes,
    tokensIn: interrupted ? null : sumOrNull(attempts.map((a) => a.metrics.promptTokens)),
    tokensOut: interrupted ? null : tokensOut,
    tokensPerSec:
      !interrupted && tokensOut !== null && attemptLatencyMs > 0
        ? Math.round((tokensOut / attemptLatencyMs) * 1000)
        : null,
    costUsd: interrupted ? null : sumOrNull(attempts.map((a) => a.metrics.estimatedCostUsd)),
  };
}

export function formatCost(cost: number | null): string {
  if (cost === null) return "—";
  if (cost < 0.0001 && cost > 0) return "<$0.0001";
  return `$${cost.toFixed(4)}`;
}
