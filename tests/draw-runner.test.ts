import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import type { Drawing } from "../shared/schema";
import { GLOBAL_DEFAULT_CONSTRAINTS, PALETTES } from "../shared/tasks";
import {
  runDrawWithRetry,
  type DrawStreamEvent,
} from "../server/draw-runner";
import { createApp } from "../server/index";
import { MAX_RETRY_ECHO_CHARS } from "../server/prompts";
import {
  AnthropicProvider,
  classifyAnthropicError,
} from "../server/providers/anthropic";
import {
  GeminiProvider,
  type GeminiProviderOptions,
} from "../server/providers/gemini";
import {
  ProviderError,
  computeEstimatedCostUsd,
  getModelConfigs,
  type ChatMessage,
  type LLMProvider,
  type LLMStreamOptions,
  type StreamChunk,
} from "../server/providers/types";

const VALID_DRAWING: Drawing = {
  title: "Sun Over Hill",
  background: "#0F172A",
  shapes: [
    { type: "circle", cx: 200, cy: 120, r: 40, fill: "#F59E0B", label: "sun" },
    { type: "rect", x: 0, y: 260, width: 400, height: 140, fill: "#F43F5E", label: "sea" },
    { type: "triangle", points: [[180, 260], [200, 180], [220, 260]], fill: "#FEF3C7", label: "tower" },
  ],
};

function chunkString(text: string, size = 24): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) {
    out.push(text.slice(i, i + size));
  }
  return out;
}

function makeScriptedProvider(
  scripts: Array<
    (
      messages: ChatMessage[],
      options: LLMStreamOptions,
    ) => AsyncGenerator<StreamChunk>
  >,
): { provider: LLMProvider; calls: ChatMessage[][] } {
  const calls: ChatMessage[][] = [];
  let idx = 0;

  const provider: LLMProvider = {
    async *stream(messages, options) {
      calls.push(messages);
      const fn = scripts[idx++];
      if (!fn) {
        throw new Error(`Unexpected provider call #${idx}`);
      }
      yield* fn(messages, options);
    },
  };

  return { provider, calls };
}

async function* yieldText(
  text: string,
  extra: Partial<StreamChunk> = {},
): AsyncGenerator<StreamChunk> {
  for (const part of chunkString(text, 30)) {
    yield { textDelta: part };
  }
  yield {
    textDelta: "",
    finishReason: extra.finishReason ?? "stop",
    usage: extra.usage ?? {
      promptTokens: 500,
      completionTokens: 200,
      thinkingTokens: 50,
    },
  };
}

describe("runDrawWithRetry", () => {
  const models = getModelConfigs();
  const geminiConfig = models["gemini-3.8-flash"];
  const claudeConfig = models["claude-haiku"];

  it("streams progressive previews and passes on Attempt 1 without emitting title events", async () => {
    const { provider, calls } = makeScriptedProvider([
      () => yieldText(JSON.stringify(VALID_DRAWING)),
    ]);
    const events: DrawStreamEvent[] = [];

    const result = await runDrawWithRetry({
      duelId: "duel-1",
      modelConfig: geminiConfig,
      provider,
      prompt: "A sunset over the sea",
      constraints: GLOBAL_DEFAULT_CONSTRAINTS,
      onEvent: (ev) => {
        events.push(ev);
      },
    });

    expect(calls).toHaveLength(1);
    expect(result.finalOutcome).toBe("pass_attempt_1");
    expect(result.finalDrawing).toEqual(VALID_DRAWING);
    expect(result.attempts).toHaveLength(1);
    expect(result.attempts[0]?.metrics.ttfsMs).not.toBeNull();

    const eventTypes = events.map((e) => e.type);
    expect(eventTypes[0]).toBe("attempt_start");
    expect(eventTypes).toContain("background");
    expect(events.filter((e) => e.type === "shape_preview")).toHaveLength(3);
    expect(eventTypes.at(-1)).toBe("attempt_complete");
    expect((eventTypes as string[]).includes("title")).toBe(false);
  });

  it("recovers on Attempt 2 after markdown-fenced JSON on Attempt 1 and preserves Attempt-1 previews", async () => {
    const fencedAttempt1 = "```json\n" + JSON.stringify(VALID_DRAWING) + "\n```";
    const { provider, calls } = makeScriptedProvider([
      () =>
        yieldText(fencedAttempt1, {
          usage: { promptTokens: 400, completionTokens: 150, thinkingTokens: 0 },
        }),
      () =>
        yieldText(JSON.stringify(VALID_DRAWING), {
          usage: { promptTokens: 600, completionTokens: 160, thinkingTokens: 40 },
        }),
    ]);

    const events: DrawStreamEvent[] = [];
    const result = await runDrawWithRetry({
      duelId: "duel-2",
      modelConfig: geminiConfig,
      provider,
      prompt: "A sunset",
      constraints: GLOBAL_DEFAULT_CONSTRAINTS,
      onEvent: (ev) => {
        events.push(ev);
      },
    });

    expect(calls).toHaveLength(2);
    expect(result.finalOutcome).toBe("pass_attempt_2");
    expect(result.attempts).toHaveLength(2);
    expect(result.attempts[0]?.strictJsonValid).toBe(false);
    expect(result.attempts[0]?.previewShapes).toHaveLength(3);
    expect(result.attempts[1]?.strictJsonValid).toBe(true);
    // Gemini totalTokens: (400 + 150 + 0) + (600 + 160 + 40) = 1350
    expect(result.totalTokens).toBe(1350);

    // Attempt 2 prompt should include failed output and exact Stage 1 error
    const retryMessages = calls[1]!;
    expect(retryMessages[2]?.role).toBe("assistant");
    expect(retryMessages[2]?.content).toContain("```json");
    expect(retryMessages[3]?.content).toContain("Strict JSON parse failed");

    const completes = events.filter((e) => e.type === "attempt_complete");
    expect(completes).toHaveLength(2);
    expect(completes[0]?.status).toBe("validation_failed");
    expect(completes[0]?.willRetry).toBe(true);
    expect(completes[1]?.status).toBe("valid");
    expect(completes[1]?.willRetry).toBe(false);
  });

  it("caps echoed Attempt-1 output at 4000 chars and passes exact Palette Lock errors into Attempt 2", async () => {
    const padding = " ".repeat(MAX_RETRY_ECHO_CHARS + 600);
    const badPaletteDrawing: Drawing = {
      ...VALID_DRAWING,
      shapes: [
        { type: "circle", cx: 200, cy: 120, r: 40, fill: "#34D399" },
        ...VALID_DRAWING.shapes.slice(1),
      ],
    };
    const hugeAttempt1 = JSON.stringify(badPaletteDrawing) + padding;

    const { provider, calls } = makeScriptedProvider([
      () => yieldText(hugeAttempt1),
      () => yieldText(JSON.stringify(VALID_DRAWING)),
    ]);

    const result = await runDrawWithRetry({
      duelId: "duel-palette",
      modelConfig: geminiConfig,
      provider,
      prompt: "Lighthouse",
      constraints: {
        ...GLOBAL_DEFAULT_CONSTRAINTS,
        allowedPalette: PALETTES[0]!.colors,
      },
    });

    expect(result.finalOutcome).toBe("pass_attempt_2");
    const echoedAssistant = calls[1]![2]!.content;
    expect(echoedAssistant.length).toBeLessThanOrEqual(MAX_RETRY_ECHO_CHARS + 20);
    expect(echoedAssistant).toContain("...[truncated]");
    expect(calls[1]![3]!.content).toContain("shapes[0].fill");
    expect(calls[1]![3]!.content).toContain("#34D399");
  });

  it("recovers from output truncation (finishReason: length) with targeted retry guidance", async () => {
    const truncated = '{"title":"Cut Off","background":"#0F172A","shapes":[{"type":"circle","cx":100';
    const { provider, calls } = makeScriptedProvider([
      () => yieldText(truncated, { finishReason: "length" }),
      () => yieldText(JSON.stringify(VALID_DRAWING)),
    ]);

    const result = await runDrawWithRetry({
      duelId: "duel-trunc",
      modelConfig: geminiConfig,
      provider,
      prompt: "Scene",
      constraints: GLOBAL_DEFAULT_CONSTRAINTS,
    });

    expect(result.finalOutcome).toBe("pass_attempt_2");
    expect(calls[1]![3]!.content).toContain("truncated at the token limit");
  });

  it("enforces hard 2-attempt cap when both attempts fail validation", async () => {
    const { provider, calls } = makeScriptedProvider([
      () => yieldText("not json at all"),
      () => yieldText('{"title":"Still bad","shapes":[]}'),
    ]);
    const events: DrawStreamEvent[] = [];

    const result = await runDrawWithRetry({
      duelId: "duel-fail",
      modelConfig: geminiConfig,
      provider,
      prompt: "Fail test",
      constraints: GLOBAL_DEFAULT_CONSTRAINTS,
      onEvent: (ev) => {
        events.push(ev);
      },
    });

    expect(calls).toHaveLength(2);
    expect(result.finalOutcome).toBe("failed");
    expect(result.attempts).toHaveLength(2);
    const completes = events.filter((e) => e.type === "attempt_complete");
    expect(completes[1]?.willRetry).toBe(false);
  });

  it("isolates 429 rate_limit and safety errors without consuming the validation retry", async () => {
    const rateLimited = makeScriptedProvider([
      async function* () {
        throw new ProviderError("rate_limit", "429 Too Many Requests", {
          status: 429,
          retryAfterMs: 2000,
        });
      },
    ]);
    const rateEvents: DrawStreamEvent[] = [];
    const rateRes = await runDrawWithRetry({
      duelId: "duel-429",
      modelConfig: geminiConfig,
      provider: rateLimited.provider,
      prompt: "Rate test",
      constraints: GLOBAL_DEFAULT_CONSTRAINTS,
      onEvent: (ev) => {
        rateEvents.push(ev);
      },
    });

    expect(rateLimited.calls).toHaveLength(1);
    expect(rateRes.finalOutcome).toBe("provider_error");
    expect(rateRes.providerError?.category).toBe("rate_limit");
    expect(rateRes.providerError?.retryAfterMs).toBe(2000);
    expect(rateEvents.some((e) => e.type === "provider_error" && e.category === "rate_limit")).toBe(
      true,
    );

    const safetyBlocked = makeScriptedProvider([
      async function* () {
        yield { textDelta: "", finishReason: "safety" };
      },
    ]);
    const safetyRes = await runDrawWithRetry({
      duelId: "duel-safety",
      modelConfig: claudeConfig,
      provider: safetyBlocked.provider,
      prompt: "Safety test",
      constraints: GLOBAL_DEFAULT_CONSTRAINTS,
    });
    expect(safetyBlocked.calls).toHaveLength(1);
    expect(safetyRes.finalOutcome).toBe("provider_error");
    expect(safetyRes.providerError?.category).toBe("safety");
  });

  it("enforces first-token and attempt-total timeouts without retrying", async () => {
    const hangingProvider = makeScriptedProvider([
      async function* () {
        await new Promise(() => {
          // Never resolves (simulates stuck stream ignoring AbortSignal)
        });
        yield { textDelta: "" };
      },
    ]);

    const firstTokenRes = await runDrawWithRetry({
      duelId: "duel-ft-timeout",
      modelConfig: geminiConfig,
      provider: hangingProvider.provider,
      prompt: "Hang",
      constraints: GLOBAL_DEFAULT_CONSTRAINTS,
      timeouts: { firstTokenMs: 35, attemptTotalMs: 500 },
    });
    expect(hangingProvider.calls).toHaveLength(1);
    expect(firstTokenRes.finalOutcome).toBe("provider_error");
    expect(firstTokenRes.providerError?.category).toBe("timeout");
    expect(firstTokenRes.providerError?.message).toContain("first token");

    const slowProvider = makeScriptedProvider([
      async function* () {
        yield { textDelta: '{"title":"Slow"' };
        await new Promise(() => {});
      },
    ]);
    const totalRes = await runDrawWithRetry({
      duelId: "duel-total-timeout",
      modelConfig: geminiConfig,
      provider: slowProvider.provider,
      prompt: "Slow",
      constraints: GLOBAL_DEFAULT_CONSTRAINTS,
      timeouts: { firstTokenMs: 500, attemptTotalMs: 50 },
    });
    expect(slowProvider.calls).toHaveLength(1);
    expect(totalRes.finalOutcome).toBe("provider_error");
    expect(totalRes.providerError?.category).toBe("timeout");
  });

  it("stops cleanly on client AbortSignal without emitting provider_error", async () => {
    const controller = new AbortController();
    const { provider, calls } = makeScriptedProvider([
      async function* () {
        yield { textDelta: '{"title":"Abort' };
        controller.abort();
        await new Promise((r) => setTimeout(r, 50));
      },
    ]);
    const events: DrawStreamEvent[] = [];

    const result = await runDrawWithRetry({
      duelId: "duel-abort",
      modelConfig: geminiConfig,
      provider,
      prompt: "Abort me",
      constraints: GLOBAL_DEFAULT_CONSTRAINTS,
      signal: controller.signal,
      onEvent: (ev) => {
        events.push(ev);
      },
    });

    expect(calls).toHaveLength(1);
    expect(result.finalOutcome).toBe("aborted");
    expect(events.some((e) => e.type === "provider_error")).toBe(false);
  });

  it("computes costs without double-counting Anthropic thinking tokens and preserves null unknowns", () => {
    // Gemini: candidates (500) + thoughts (200) = 700 billable output
    const geminiCost = computeEstimatedCostUsd(geminiConfig, {
      promptTokens: 1_000_000,
      completionTokens: 500_000,
      thinkingTokens: 200_000,
    });
    expect(geminiCost).toBeCloseTo(
      geminiConfig.inputCostPer1M + 0.7 * geminiConfig.outputCostPer1M,
      6,
    );

    // Anthropic: output_tokens (1_000_000) ALREADY includes thinking_tokens (600_000)
    const claudeCost = computeEstimatedCostUsd(claudeConfig, {
      promptTokens: 1_000_000,
      completionTokens: 1_000_000,
      thinkingTokens: 600_000,
    });
    expect(claudeCost).toBeCloseTo(
      claudeConfig.inputCostPer1M + claudeConfig.outputCostPer1M,
      6,
    );

    // Missing tokens stay null
    expect(
      computeEstimatedCostUsd(claudeConfig, {
        promptTokens: null,
        completionTokens: 500,
        thinkingTokens: null,
      }),
    ).toBeNull();
  });

  it("classifies Gemini promptFeedback.blockReason and explicit error finishReason as provider errors without retrying", async () => {
    let geminiCalls = 0;
    const mockGeminiClient = {
      models: {
        generateContentStream: async () => {
          geminiCalls++;
          return (async function* () {
            yield {
              text: "",
              promptFeedback: { blockReason: "SAFETY" },
              candidates: [],
            };
          })();
        },
      },
    };

    const geminiProvider = new GeminiProvider({
      client: mockGeminiClient as unknown as GeminiProviderOptions["client"],
    });
    const blockEvents: DrawStreamEvent[] = [];
    const blockRes = await runDrawWithRetry({
      duelId: "duel-prompt-block",
      modelConfig: geminiConfig,
      provider: geminiProvider,
      prompt: "Blocked prompt",
      constraints: GLOBAL_DEFAULT_CONSTRAINTS,
      onEvent: (ev) => {
        blockEvents.push(ev);
      },
    });

    expect(geminiCalls).toBe(1);
    expect(blockRes.finalOutcome).toBe("provider_error");
    expect(blockRes.providerError?.category).toBe("safety");
    expect(blockEvents.some((e) => e.type === "attempt_complete")).toBe(false);
    expect(blockEvents.filter((e) => e.type === "provider_error")).toHaveLength(1);

    const errFinish = makeScriptedProvider([
      async function* () {
        yield { textDelta: "", finishReason: "error" };
      },
    ]);
    const errEvents: DrawStreamEvent[] = [];
    const errRes = await runDrawWithRetry({
      duelId: "duel-err-finish",
      modelConfig: geminiConfig,
      provider: errFinish.provider,
      prompt: "Error finish",
      constraints: GLOBAL_DEFAULT_CONSTRAINTS,
      onEvent: (ev) => {
        errEvents.push(ev);
      },
    });
    expect(errFinish.calls).toHaveLength(1);
    expect(errRes.finalOutcome).toBe("provider_error");
    expect(errRes.providerError?.category).toBe("network");
    expect(errEvents.some((e) => e.type === "attempt_complete")).toBe(false);
  });

  it("disables hidden Anthropic SDK retries (maxRetries: 0), preserves Retry-After, and classifies APIConnectionTimeoutError", async () => {
    let fetchCalls = 0;
    const mockFetch: typeof globalThis.fetch = async () => {
      fetchCalls++;
      return new Response(
        JSON.stringify({
          type: "error",
          error: { type: "rate_limit_error", message: "Rate limited" },
        }),
        {
          status: 429,
          headers: {
            "content-type": "application/json",
            "retry-after": "2",
          },
        },
      );
    };

    const anthropicProvider = new AnthropicProvider({
      apiKey: "test-key",
      fetch: mockFetch,
    });

    const res = await runDrawWithRetry({
      duelId: "duel-anth-429",
      modelConfig: claudeConfig,
      provider: anthropicProvider,
      prompt: "Sunset",
      constraints: GLOBAL_DEFAULT_CONSTRAINTS,
    });

    expect(fetchCalls).toBe(1);
    expect(res.finalOutcome).toBe("provider_error");
    expect(res.providerError?.category).toBe("rate_limit");
    expect(res.providerError?.retryAfterMs).toBe(2000);

    const timeoutErr = classifyAnthropicError(new Anthropic.APIConnectionTimeoutError());
    expect(timeoutErr.category).toBe("timeout");
  });

  it("clears first-token timer on thinking heartbeats, handles Attempt-2 provider errors, and replaces whitespace-only echo", async () => {
    const { provider: thinkingProvider } = makeScriptedProvider([
      async function* () {
        // Heartbeat arrives within 10ms (< firstTokenMs 40ms), then text arrives at 60ms (> firstTokenMs)
        await new Promise((r) => setTimeout(r, 10));
        yield { textDelta: "" };
        await new Promise((r) => setTimeout(r, 50));
        yield* yieldText(JSON.stringify(VALID_DRAWING));
      },
    ]);

    const thinkRes = await runDrawWithRetry({
      duelId: "duel-think",
      modelConfig: claudeConfig,
      provider: thinkingProvider,
      prompt: "Think first",
      constraints: GLOBAL_DEFAULT_CONSTRAINTS,
      timeouts: { firstTokenMs: 40, attemptTotalMs: 500 },
    });
    expect(thinkRes.finalOutcome).toBe("pass_attempt_1");

    const { provider: a2ErrProvider, calls: a2Calls } = makeScriptedProvider([
      () => yieldText("   \n\t  "),
      async function* () {
        throw new Error("socket hang up");
      },
    ]);
    const a2Res = await runDrawWithRetry({
      duelId: "duel-a2-err",
      modelConfig: geminiConfig,
      provider: a2ErrProvider,
      prompt: "Whitespace then network error",
      constraints: GLOBAL_DEFAULT_CONSTRAINTS,
    });
    expect(a2Res.finalOutcome).toBe("provider_error");
    expect(a2Res.attempts).toHaveLength(1);
    expect(a2Res.providerError?.attempt).toBe(2);
    expect(a2Res.providerError?.category).toBe("network");
    expect(a2Calls[1]?.[2]?.content).toBe("(empty output)");
  });
});

describe("POST /api/draw/stream", () => {
  it("streams SSE events cleanly and resolves constraints server-side", async () => {
    const { provider } = makeScriptedProvider([
      () => yieldText(JSON.stringify(VALID_DRAWING)),
    ]);

    const testApp = createApp({
      getProvider: (modelId) => (modelId === "gemini-3.8-flash" ? provider : null),
    });

    const res = await testApp.request("/api/draw/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        duelId: "sse-1",
        modelId: "gemini-3.8-flash",
        prompt: "Sunset",
        mode: "ten_shapes",
      }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const rawSse = await res.text();
    expect(rawSse).toContain("event: attempt_start");
    expect(rawSse).toContain("event: background");
    expect(rawSse).toContain("event: shape_preview");
    expect(rawSse).toContain("event: attempt_complete");
    expect(rawSse).not.toContain("event: title");
  });

  it("accepts gemini-4-hydrogen and claude-sonnet-5-5 and rejects unknown modelIds", async () => {
    const seenModels: string[] = [];
    const { provider } = makeScriptedProvider([
      () => yieldText(JSON.stringify(VALID_DRAWING)),
      () => yieldText(JSON.stringify(VALID_DRAWING)),
    ]);

    const testApp = createApp({
      getProvider: (modelId) => {
        seenModels.push(modelId);
        return provider;
      },
    });

    const res1 = await testApp.request("/api/draw/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        duelId: "sse-h",
        modelId: "gemini-4-hydrogen",
        prompt: "Sun",
      }),
    });
    expect(res1.status).toBe(200);
    await res1.text();

    const res2 = await testApp.request("/api/draw/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        duelId: "sse-s",
        modelId: "claude-sonnet-5-5",
        prompt: "Sun",
      }),
    });
    expect(res2.status).toBe(200);
    await res2.text();

    expect(seenModels).toEqual(["gemini-4-hydrogen", "claude-sonnet-5-5"]);

    const badModel = await testApp.request("/api/draw/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        duelId: "sse-bad-model",
        modelId: "unknown-model",
        prompt: "Sun",
      }),
    });
    expect(badModel.status).toBe(400);
  });

  it("returns 400 for invalid requests and 503 when provider API key is missing", async () => {
    const testApp = createApp({
      env: {},
      getProvider: () => null,
    });

    const badTask = await testApp.request("/api/draw/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        duelId: "sse-bad",
        modelId: "gemini-3.8-flash",
        prompt: "Test",
        taskId: "T99",
      }),
    });
    expect(badTask.status).toBe(400);

    const missingKey = await testApp.request("/api/draw/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        duelId: "sse-nokey",
        modelId: "claude-haiku",
        prompt: "Test",
      }),
    });
    expect(missingKey.status).toBe(503);

    const badJson = await testApp.request("/api/draw/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{not-json",
    });
    expect(badJson.status).toBe(400);

    const badPalette = await testApp.request("/api/draw/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        duelId: "sse-bad-pal",
        modelId: "gemini-3.8-flash",
        prompt: "Test",
        mode: "palette_lock",
        paletteId: "nonexistent-palette",
      }),
    });
    expect(badPalette.status).toBe(400);
  });

  it("cancels upstream provider AbortSignal promptly when the SSE reader disconnects", async () => {
    let upstreamAborted = false;
    let providerCalls = 0;

    const suspendingProvider: LLMProvider = {
      async *stream(_messages, options) {
        providerCalls++;
        options.signal?.addEventListener("abort", () => {
          upstreamAborted = true;
        });
        yield { textDelta: '{"title":"Live","background":"#0F172A","shapes":[' };
        await new Promise<void>((resolve) => {
          options.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    };

    const testApp = createApp({
      getProvider: () => suspendingProvider,
    });

    const res = await testApp.request("/api/draw/stream", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        duelId: "sse-cancel",
        modelId: "gemini-3.8-flash",
        prompt: "Cancel mid-stream",
      }),
    });

    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    const firstChunk = await reader.read();
    expect(firstChunk.done).toBe(false);
    await reader.cancel();

    // Wait briefly for abort propagation
    await new Promise((r) => setTimeout(r, 40));
    expect(upstreamAborted).toBe(true);
    expect(providerCalls).toBe(1);
  });
});
