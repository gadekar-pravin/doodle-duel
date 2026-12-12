import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { z } from "zod";
import {
  parseBenchmarkJsonl,
  summarizeBenchmarkRun,
  type BenchmarkRunMeta,
  type ModelBenchmarkSummary,
} from "../shared/benchmark";
import { ALL_MODEL_IDS, type PublicModelInfo } from "../shared/models";
import {
  getBaselineTaskById,
  getPaletteById,
  resolveConstraintsForMode,
  type TaskConstraints,
} from "../shared/tasks";
import { runDrawWithRetry } from "./draw-runner";
import { AnthropicProvider } from "./providers/anthropic";
import { GeminiProvider } from "./providers/gemini";
import {
  getModelConfigs,
  getPublicModels,
  type LLMProvider,
  type ModelId,
  type ProviderKind,
} from "./providers/types";

export interface HealthResponse {
  ok: boolean;
  providers: {
    gemini: {
      configured: boolean;
      model: string;
    };
    anthropic: {
      configured: boolean;
      model: string;
    };
  };
  models: PublicModelInfo[];
}

export function getHealthStatus(
  env: NodeJS.ProcessEnv = process.env,
): HealthResponse {
  const configs = getModelConfigs(env);
  const geminiConfigured = Boolean(env.GEMINI_API_KEY?.trim());
  const anthropicConfigured = Boolean(env.ANTHROPIC_API_KEY?.trim());

  return {
    ok: geminiConfigured && anthropicConfigured,
    providers: {
      gemini: {
        configured: geminiConfigured,
        model: configs["gemini-3.8-flash"].modelName,
      },
      anthropic: {
        configured: anthropicConfigured,
        model: configs["claude-haiku"].modelName,
      },
    },
    models: getPublicModels(env),
  };
}

const DrawStreamRequestSchema = z.object({
  duelId: z.string().trim().min(1).max(128),
  modelId: z.enum(ALL_MODEL_IDS),
  prompt: z.string().trim().min(1).max(500),
  mode: z.enum(["free_draw", "ten_shapes", "palette_lock"]).default("free_draw"),
  paletteId: z.string().trim().min(1).max(64).optional(),
  taskId: z.string().trim().min(1).max(16).optional(),
});

export interface CreateAppDeps {
  env?: NodeJS.ProcessEnv;
  getProvider?: (modelId: ModelId) => LLMProvider | null;
  benchmarksDir?: string;
  timeouts?: {
    firstTokenMs?: number;
    attemptTotalMs?: number;
  };
}

const DEFAULT_BENCHMARKS_DIR = fileURLToPath(
  new URL("../benchmarks/results", import.meta.url),
);
const SAFE_RUN_ID_REGEX = /^[a-zA-Z0-9._-]+$/;

export interface BenchmarkRunListItem {
  runId: string;
  filename: string;
  startedAt: string;
  recordCount: number;
  meta: BenchmarkRunMeta;
  summary: ModelBenchmarkSummary[];
}

export function createApp(deps: CreateAppDeps = {}): Hono {
  const env = deps.env ?? process.env;
  const benchmarksDir = deps.benchmarksDir ?? DEFAULT_BENCHMARKS_DIR;
  const cachedProviders: Partial<Record<ProviderKind, LLMProvider>> = {};
  const modelConfigs = getModelConfigs(env);

  const resolveProvider = (modelId: ModelId): LLMProvider | null => {
    if (deps.getProvider) {
      return deps.getProvider(modelId);
    }
    const kind = modelConfigs[modelId].provider;
    if (cachedProviders[kind]) {
      return cachedProviders[kind]!;
    }
    if (kind === "gemini") {
      if (!env.GEMINI_API_KEY?.trim()) return null;
      cachedProviders.gemini = new GeminiProvider({
        apiKey: env.GEMINI_API_KEY,
        jsonMode: env.GEMINI_JSON_MODE?.trim().toLowerCase() === "true",
      });
      return cachedProviders.gemini;
    }
    if (kind === "anthropic") {
      if (!env.ANTHROPIC_API_KEY?.trim()) return null;
      cachedProviders.anthropic = new AnthropicProvider({
        apiKey: env.ANTHROPIC_API_KEY,
      });
      return cachedProviders.anthropic;
    }
    return null;
  };

  const server = new Hono();

  server.get("/api/health", (c) => {
    return c.json(getHealthStatus(env));
  });

  server.get("/api/benchmarks", (c) => {
    if (!fs.existsSync(benchmarksDir)) {
      return c.json({ runs: [] });
    }

    const files = fs
      .readdirSync(benchmarksDir)
      .filter((f) => f.endsWith(".jsonl"))
      .sort()
      .reverse();

    const runs: BenchmarkRunListItem[] = [];
    for (const filename of files) {
      const fullPath = path.join(benchmarksDir, filename);
      try {
        const raw = fs.readFileSync(fullPath, "utf-8");
        const parsed = parseBenchmarkJsonl(raw);
        runs.push({
          runId: filename.replace(/\.jsonl$/, ""),
          filename,
          startedAt: parsed.meta.startedAt,
          recordCount: parsed.records.length,
          meta: parsed.meta,
          summary: summarizeBenchmarkRun(parsed.meta, parsed.records),
        });
      } catch {
        // Skip unreadable or malformed JSONL files
      }
    }

    return c.json({ runs });
  });

  server.get("/api/benchmarks/:runId", (c) => {
    const runId = c.req.param("runId");
    if (!SAFE_RUN_ID_REGEX.test(runId)) {
      return c.json({ error: "Invalid benchmark runId." }, 400);
    }

    const fullPath = path.join(benchmarksDir, `${runId}.jsonl`);
    if (!fs.existsSync(fullPath)) {
      return c.json({ error: `Benchmark run "${runId}" not found.` }, 404);
    }

    try {
      const raw = fs.readFileSync(fullPath, "utf-8");
      const parsed = parseBenchmarkJsonl(raw);
      return c.json({
        runId,
        meta: parsed.meta,
        records: parsed.records,
        summary: summarizeBenchmarkRun(parsed.meta, parsed.records),
      });
    } catch (err) {
      return c.json(
        {
          error:
            err instanceof Error
              ? err.message
              : "Failed to parse benchmark JSONL.",
        },
        500,
      );
    }
  });

  server.post("/api/draw/stream", async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON request body." }, 400);
    }

    const parsed = DrawStreamRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json(
        {
          error: "Invalid request parameters.",
          issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
        },
        400,
      );
    }

    const { duelId, modelId, prompt, mode, paletteId, taskId } = parsed.data;

    let constraints: TaskConstraints;
    if (taskId) {
      const task = getBaselineTaskById(taskId);
      if (!task) {
        return c.json({ error: `Unknown taskId "${taskId}".` }, 400);
      }
      constraints = task.constraints;
    } else {
      if (mode === "palette_lock" && paletteId && !getPaletteById(paletteId)) {
        return c.json({ error: `Unknown paletteId "${paletteId}".` }, 400);
      }
      constraints = resolveConstraintsForMode(mode, paletteId);
    }

    const modelConfig = modelConfigs[modelId];
    const provider = resolveProvider(modelId);
    if (!provider) {
      const missingKey =
        modelConfig.provider === "gemini" ? "GEMINI_API_KEY" : "ANTHROPIC_API_KEY";
      return c.json(
        { error: `${missingKey} is not configured on the server.` },
        503,
      );
    }

    const abortController = new AbortController();
    const encoder = new TextEncoder();

    const onRequestAbort = () => {
      abortController.abort();
    };
    const reqSignal = c.req.raw.signal;
    if (reqSignal.aborted) {
      abortController.abort();
    } else {
      reqSignal.addEventListener("abort", onRequestAbort, { once: true });
    }

    let closed = false;

    const readable = new ReadableStream<Uint8Array>({
      start(controller) {
        const closeSafe = () => {
          if (closed) return;
          closed = true;
          reqSignal.removeEventListener("abort", onRequestAbort);
          try {
            controller.close();
          } catch {
            // Stream already closed or cancelled
          }
        };

        void runDrawWithRetry({
          duelId,
          modelConfig,
          provider,
          prompt,
          constraints,
          signal: abortController.signal,
          timeouts: deps.timeouts,
          onEvent: (ev) => {
            if (closed || abortController.signal.aborted) return;
            const frame = `event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`;
            try {
              controller.enqueue(encoder.encode(frame));
            } catch {
              abortController.abort();
            }
          },
        })
          .catch(() => {
            // Unexpected runner failure; close SSE stream cleanly
          })
          .finally(() => {
            closeSafe();
          });
      },
      cancel() {
        closed = true;
        reqSignal.removeEventListener("abort", onRequestAbort);
        abortController.abort();
      },
    });

    return new Response(readable, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      },
    });
  });

  return server;
}

export const app = createApp();

const isDirectRun =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isDirectRun) {
  const port = Number(process.env.PORT) || 3001;
  serve({ fetch: app.fetch, port }, (info) => {
    console.log(`Doodle Duel API listening on http://localhost:${info.port}`);
  });
}
