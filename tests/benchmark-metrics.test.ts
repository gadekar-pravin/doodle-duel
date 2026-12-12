import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  formatBenchmarkMarkdownTable,
  makeVisualScoreKey,
  parseBenchmarkJsonl,
  summarizeBenchmarkRun,
  type BenchmarkRunMeta,
  type BenchmarkTaskRecord,
} from "../shared/benchmark";
import { createApp } from "../server/index";

const SAMPLE_META: BenchmarkRunMeta = {
  type: "run_meta",
  runId: "2026-12-12T10-00-00Z",
  startedAt: "2026-12-12T10:00:00.000Z",
  promptVersion: "v1",
  jsonMode: "prompt",
  runsPerTask: 1,
  maxOutputTokens: 4096,
  models: {
    "gemini-3.8-flash": {
      modelName: "gemini-3.8-flash",
      displayName: "Gemini 3.8 Flash",
      temperature: 0.2,
      thinkingLevel: "LOW",
      inputCostPer1M: 0.75,
      outputCostPer1M: 3.75,
      thinkingTokensIncludedInOutput: false,
    },
    "claude-haiku": {
      modelName: "claude-haiku-5-5",
      displayName: "Claude Haiku",
      temperature: null,
      thinkingLevel: null,
      inputCostPer1M: 1.0,
      outputCostPer1M: 5.0,
      thinkingTokensIncludedInOutput: true,
    },
  },
};

const SAMPLE_RECORDS: BenchmarkTaskRecord[] = [
  {
    type: "task_result",
    taskId: "T01",
    category: "Simple Object",
    prompt: "Sun",
    modelId: "gemini-3.8-flash",
    modelName: "gemini-3.8-flash",
    runIndex: 1,
    attempts: [
      {
        attempt: 1,
        rawOutput: "{}",
        strictJsonValid: true,
        schemaValid: true,
        constraintsValid: true,
        errors: [],
        warnings: [],
        ttfsMs: 1200,
        latencyMs: 3000,
        promptTokens: 800,
        completionTokens: 400,
        thinkingTokens: 100,
        estimatedCostUsd: 0.002475,
      },
    ],
    finalOutcome: "pass_attempt_1",
    totalLatencyMs: 3000,
    totalTokens: 1300,
    estimatedCostUsd: 0.002475,
  },
  {
    type: "task_result",
    taskId: "T02",
    category: "Simple Object",
    prompt: "House",
    modelId: "gemini-3.8-flash",
    modelName: "gemini-3.8-flash",
    runIndex: 1,
    attempts: [
      {
        attempt: 1,
        rawOutput: "```json```",
        strictJsonValid: false,
        schemaValid: false,
        constraintsValid: false,
        errors: [{ stage: 1, path: "root", message: "bad json" }],
        warnings: [],
        ttfsMs: 1600,
        latencyMs: 2500,
        promptTokens: 800,
        completionTokens: 300,
        thinkingTokens: 0,
        estimatedCostUsd: 0.001725,
      },
      {
        attempt: 2,
        rawOutput: "{}",
        strictJsonValid: true,
        schemaValid: true,
        constraintsValid: true,
        errors: [],
        warnings: [],
        ttfsMs: 1100,
        latencyMs: 2500,
        promptTokens: 1200,
        completionTokens: 350,
        thinkingTokens: 50,
        estimatedCostUsd: 0.0024,
      },
    ],
    finalOutcome: "pass_attempt_2",
    totalLatencyMs: 5000,
    totalTokens: 2700,
    estimatedCostUsd: 0.004125,
  },
  {
    // Provider error must be excluded from valid-JSON denominator!
    type: "task_result",
    taskId: "T03",
    category: "Simple Object",
    prompt: "Sailboat",
    modelId: "gemini-3.8-flash",
    modelName: "gemini-3.8-flash",
    runIndex: 1,
    providerError: { attempt: 1, category: "rate_limit", message: "429" },
    attempts: [],
    finalOutcome: "provider_error",
    totalLatencyMs: 200,
    totalTokens: null,
    estimatedCostUsd: null,
  },
  {
    type: "task_result",
    taskId: "T01",
    category: "Simple Object",
    prompt: "Sun",
    modelId: "claude-haiku",
    modelName: "claude-haiku-5-5",
    runIndex: 1,
    attempts: [
      {
        attempt: 1,
        rawOutput: "{}",
        strictJsonValid: true,
        schemaValid: true,
        constraintsValid: true,
        errors: [],
        warnings: [],
        ttfsMs: 4000,
        latencyMs: 6000,
        promptTokens: 900,
        completionTokens: 1200,
        thinkingTokens: 600,
        estimatedCostUsd: 0.0069,
      },
    ],
    finalOutcome: "pass_attempt_1",
    totalLatencyMs: 6000,
    totalTokens: 2100,
    estimatedCostUsd: 0.0069,
  },
];

describe("Benchmark JSONL parser, metrics aggregation, and Markdown formatter", () => {
  it("parses JSONL, excludes provider_error from denominators, and computes accurate metrics", () => {
    const jsonl = [SAMPLE_META, ...SAMPLE_RECORDS]
      .map((line) => JSON.stringify(line))
      .join("\n");

    const parsed = parseBenchmarkJsonl(jsonl);
    expect(parsed.meta.runId).toBe(SAMPLE_META.runId);
    expect(parsed.records).toHaveLength(4);

    const summaries = summarizeBenchmarkRun(parsed.meta, parsed.records, {
      [makeVisualScoreKey("T01", 1, "gemini-3.8-flash")]: 2,
      [makeVisualScoreKey("T02", 1, "gemini-3.8-flash")]: 1,
    });

    const gemini = summaries.find((s) => s.modelId === "gemini-3.8-flash")!;
    expect(gemini.totalTasks).toBe(3);
    expect(gemini.completedTasks).toBe(2);
    expect(gemini.providerErrors).toBe(1);
    expect(gemini.validatedSuccessCount).toBe(2);
    expect(gemini.validatedSuccessRate).toBe(1);
    expect(gemini.rawJsonAttempt1Rate).toBe(0.5);
    expect(gemini.rawJsonFinalRate).toBe(1);
    expect(gemini.retriesInitiated).toBe(1);
    expect(gemini.retryRecoveredCount).toBe(1);
    expect(gemini.avgTtfsMs).toBe(1400);
    expect(gemini.medianLatencyMs).toBe(4000);
    expect(gemini.maxLatencyMs).toBe(5000);
    expect(gemini.totalTokens).toBe(4000);
    expect(gemini.blindVisualAvg).toBe(1.5);
    expect(gemini.blindVisualCount).toBe(2);

    const claude = summaries.find((s) => s.modelId === "claude-haiku")!;
    // Anthropic billable output = 1200 (not 1200+600), latency = 6s -> 200.0 tok/s
    expect(claude.tokensPerSec).toBe(200);
    expect(claude.blindVisualAvg).toBeNull();

    const md = formatBenchmarkMarkdownTable(summaries);
    expect(md).toContain("Gemini 3.8 Flash (`gemini-3.8-flash`)");
    expect(md).toContain("2/2 (100%)");
    expect(md).toContain("50% / 100%");
    expect(md).toContain("1/1");
    expect(md).toContain("1.50/2.0 (2)");
    expect(md).toContain("—/2.0");
  });

  it("serves saved JSONL runs via GET /api/benchmarks and blocks path traversal", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "doodle-bench-"));
    try {
      const jsonl = [SAMPLE_META, ...SAMPLE_RECORDS]
        .map((line) => JSON.stringify(line))
        .join("\n");
      fs.writeFileSync(path.join(tmpDir, `${SAMPLE_META.runId}.jsonl`), jsonl);

      const testApp = createApp({ benchmarksDir: tmpDir });

      const listRes = await testApp.request("/api/benchmarks");
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as {
        runs: Array<{ runId: string; recordCount: number }>;
      };
      expect(listBody.runs).toHaveLength(1);
      expect(listBody.runs[0]?.runId).toBe(SAMPLE_META.runId);
      expect(listBody.runs[0]?.recordCount).toBe(4);

      const detailRes = await testApp.request(
        `/api/benchmarks/${SAMPLE_META.runId}`,
      );
      expect(detailRes.status).toBe(200);
      const detailBody = (await detailRes.json()) as {
        records: BenchmarkTaskRecord[];
      };
      expect(detailBody.records).toHaveLength(4);

      const badIdRes = await testApp.request("/api/benchmarks/..%2F..%2Fetc");
      expect(badIdRes.status).toBe(400);

      const missingRes = await testApp.request("/api/benchmarks/does-not-exist");
      expect(missingRes.status).toBe(404);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
