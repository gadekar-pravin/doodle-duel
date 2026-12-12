import { useCallback, useEffect, useRef, useState } from "react";
import type { ModelId } from "../../../shared/models";
import type { Drawing, Shape } from "../../../shared/schema";
import type { GameMode } from "../../../shared/tasks";
import type { ValidationError } from "../../../shared/validator";

export type { ModelId };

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

export interface AttemptSnapshot {
  attempt: 1 | 2;
  status: "valid" | "validation_failed";
  background: string | null;
  drawing?: Drawing;
  previewShapes: PreviewShapeEntry[];
  errors: ValidationError[];
  warnings: string[];
  rawOutput: string;
  metrics: AttemptMetrics;
}

export type StreamStatus =
  | "idle"
  | "streaming_1"
  | "retrying_2"
  | "pass_attempt_1"
  | "pass_attempt_2"
  | "failed"
  | "provider_error"
  | "stopped";

export interface ModelStreamState {
  duelId: string | null;
  status: StreamStatus;
  currentAttempt: 1 | 2;
  liveBackground: string | null;
  livePreviewShapes: PreviewShapeEntry[];
  liveRawOutput: string;
  attempt1: AttemptSnapshot | null;
  attempt2: AttemptSnapshot | null;
  providerError: {
    attempt: 1 | 2;
    category: string;
    message: string;
  } | null;
  totalLatencyMs: number | null;
}

export interface StartDrawParams {
  duelId: string;
  modelId: ModelId;
  prompt: string;
  mode: GameMode;
  paletteId?: string;
}

type IncomingSseEvent =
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
      category: string;
      message: string;
    };

const INITIAL_STATE: ModelStreamState = {
  duelId: null,
  status: "idle",
  currentAttempt: 1,
  liveBackground: null,
  livePreviewShapes: [],
  liveRawOutput: "",
  attempt1: null,
  attempt2: null,
  providerError: null,
  totalLatencyMs: null,
};

function parseSseFrames(buffer: string): { frames: string[]; remainder: string } {
  const normalized = buffer.replaceAll("\r\n", "\n");
  const parts = normalized.split("\n\n");
  const remainder = parts.pop() ?? "";
  return { frames: parts, remainder };
}

function extractSseData(frame: string): string | null {
  const dataLines: string[] = [];
  for (const line of frame.split("\n")) {
    if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }
  return dataLines.length > 0 ? dataLines.join("\n") : null;
}

export function useDrawStream() {
  const [state, setState] = useState<ModelStreamState>(INITIAL_STATE);
  const controllerRef = useRef<AbortController | null>(null);
  const activeDuelIdRef = useRef<string | null>(null);

  const cancel = useCallback(() => {
    activeDuelIdRef.current = null;
    controllerRef.current?.abort();
    controllerRef.current = null;
    setState((prev) =>
      prev.status === "streaming_1" || prev.status === "retrying_2"
        ? { ...prev, status: "stopped" }
        : prev,
    );
  }, []);

  const reset = useCallback(() => {
    cancel();
    activeDuelIdRef.current = null;
    setState(INITIAL_STATE);
  }, [cancel]);

  useEffect(() => {
    return () => {
      controllerRef.current?.abort();
    };
  }, []);

  const start = useCallback((params: StartDrawParams) => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    activeDuelIdRef.current = params.duelId;

    const startedAtMs = performance.now();

    setState({
      duelId: params.duelId,
      status: "streaming_1",
      currentAttempt: 1,
      liveBackground: null,
      livePreviewShapes: [],
      liveRawOutput: "",
      attempt1: null,
      attempt2: null,
      providerError: null,
      totalLatencyMs: null,
    });

    const handleEvent = (ev: IncomingSseEvent) => {
      if (ev.duelId !== activeDuelIdRef.current) return;

      setState((prev) => {
        if (prev.duelId !== ev.duelId) return prev;

        switch (ev.type) {
          case "attempt_start":
            return {
              ...prev,
              currentAttempt: ev.attempt,
              status: ev.attempt === 1 ? "streaming_1" : "retrying_2",
              liveBackground: null,
              livePreviewShapes: [],
              liveRawOutput: "",
            };

          case "token":
            return {
              ...prev,
              liveRawOutput: prev.liveRawOutput + ev.delta,
            };

          case "background":
            return {
              ...prev,
              liveBackground: ev.color,
            };

          case "shape_preview":
            return {
              ...prev,
              livePreviewShapes: [
                ...prev.livePreviewShapes,
                { index: ev.index, shape: ev.shape },
              ],
            };

          case "attempt_complete": {
            const snapshot: AttemptSnapshot = {
              attempt: ev.attempt,
              status: ev.status,
              background: ev.drawing?.background ?? prev.liveBackground,
              drawing: ev.drawing,
              previewShapes: ev.drawing
                ? ev.drawing.shapes.map((shape, index) => ({ index, shape }))
                : ev.previewShapes ?? prev.livePreviewShapes,
              errors: ev.errors ?? [],
              warnings: ev.warnings ?? [],
              rawOutput: ev.rawOutput,
              metrics: ev.metrics,
            };

            const nextAttempt1 = ev.attempt === 1 ? snapshot : prev.attempt1;
            const nextAttempt2 = ev.attempt === 2 ? snapshot : prev.attempt2;

            let nextStatus: StreamStatus;
            let totalLatencyMs = prev.totalLatencyMs;
            if (ev.status === "valid") {
              nextStatus = ev.attempt === 1 ? "pass_attempt_1" : "pass_attempt_2";
              totalLatencyMs = Math.round(performance.now() - startedAtMs);
            } else if (ev.willRetry) {
              nextStatus = "retrying_2";
            } else {
              nextStatus = "failed";
              totalLatencyMs = Math.round(performance.now() - startedAtMs);
            }

            return {
              ...prev,
              status: nextStatus,
              attempt1: nextAttempt1,
              attempt2: nextAttempt2,
              totalLatencyMs,
            };
          }

          case "provider_error":
            return {
              ...prev,
              status: "provider_error",
              providerError: {
                attempt: ev.attempt,
                category: ev.category,
                message: ev.message,
              },
              totalLatencyMs: Math.round(performance.now() - startedAtMs),
            };
        }
      });
    };

    void (async () => {
      try {
        const response = await fetch("/api/draw/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            duelId: params.duelId,
            modelId: params.modelId,
            prompt: params.prompt,
            mode: params.mode,
            ...(params.mode === "palette_lock" && params.paletteId
              ? { paletteId: params.paletteId }
              : {}),
          }),
          signal: controller.signal,
        });

        if (!response.ok) {
          let message = `HTTP ${response.status}`;
          try {
            const body = (await response.json()) as { error?: string };
            if (body.error) message = body.error;
          } catch {
            // Keep default status message
          }
          if (activeDuelIdRef.current !== params.duelId) return;
          setState((prev) => ({
            ...prev,
            status: "provider_error",
            providerError: { attempt: 1, category: "network", message },
            totalLatencyMs: Math.round(performance.now() - startedAtMs),
          }));
          return;
        }

        if (!response.body) {
          throw new Error("Empty response stream from server.");
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8");
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (activeDuelIdRef.current !== params.duelId) {
            void reader.cancel().catch(() => {});
            return;
          }

          buffer += decoder.decode(value, { stream: true });
          const { frames, remainder } = parseSseFrames(buffer);
          buffer = remainder;

          for (const frame of frames) {
            const rawData = extractSseData(frame);
            if (!rawData) continue;
            try {
              const parsed = JSON.parse(rawData) as IncomingSseEvent;
              handleEvent(parsed);
            } catch {
              // Ignore malformed SSE frame
            }
          }
        }

        buffer += decoder.decode();
        if (buffer.trim().length > 0) {
          const rawData = extractSseData(buffer.replaceAll("\r\n", "\n"));
          if (rawData) {
            try {
              handleEvent(JSON.parse(rawData) as IncomingSseEvent);
            } catch {
              // Ignore trailing incomplete frame
            }
          }
        }

        // Guard against server closing SSE without a terminal event
        if (activeDuelIdRef.current === params.duelId) {
          setState((prev) => {
            if (prev.duelId !== params.duelId) return prev;
            if (prev.status === "streaming_1" || prev.status === "retrying_2") {
              return {
                ...prev,
                status: "provider_error",
                providerError: {
                  attempt: prev.currentAttempt,
                  category: "network",
                  message: "Stream ended unexpectedly before completion.",
                },
                totalLatencyMs: Math.round(performance.now() - startedAtMs),
              };
            }
            return prev;
          });
        }
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          return;
        }
        if (activeDuelIdRef.current !== params.duelId) return;
        setState((prev) => ({
          ...prev,
          status: "provider_error",
          providerError: {
            attempt: prev.currentAttempt,
            category: "network",
            message: err instanceof Error ? err.message : "Stream connection failed.",
          },
          totalLatencyMs: Math.round(performance.now() - startedAtMs),
        }));
      }
    })();
  }, []);

  return { state, start, cancel, reset };
}
