import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import { z } from "zod";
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
  type LLMProvider,
  type ModelId,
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
  };
}

const DrawStreamRequestSchema = z.object({
  duelId: z.string().trim().min(1).max(128),
  modelId: z.enum(["gemini-3.8-flash", "claude-haiku"]),
  prompt: z.string().trim().min(1).max(500),
  mode: z.enum(["free_draw", "ten_shapes", "palette_lock"]).default("free_draw"),
  paletteId: z.string().trim().min(1).max(64).optional(),
  taskId: z.string().trim().min(1).max(16).optional(),
});

export interface CreateAppDeps {
  env?: NodeJS.ProcessEnv;
  getProvider?: (modelId: ModelId) => LLMProvider | null;
  timeouts?: {
    firstTokenMs?: number;
    attemptTotalMs?: number;
  };
}

export function createApp(deps: CreateAppDeps = {}): Hono {
  const env = deps.env ?? process.env;
  const cachedProviders: Partial<Record<ModelId, LLMProvider>> = {};

  const resolveProvider = (modelId: ModelId): LLMProvider | null => {
    if (deps.getProvider) {
      return deps.getProvider(modelId);
    }
    if (cachedProviders[modelId]) {
      return cachedProviders[modelId]!;
    }
    if (modelId === "gemini-3.8-flash") {
      if (!env.GEMINI_API_KEY?.trim()) return null;
      cachedProviders[modelId] = new GeminiProvider({
        apiKey: env.GEMINI_API_KEY,
        jsonMode: env.GEMINI_JSON_MODE?.trim().toLowerCase() === "true",
      });
      return cachedProviders[modelId]!;
    }
    if (modelId === "claude-haiku") {
      if (!env.ANTHROPIC_API_KEY?.trim()) return null;
      cachedProviders[modelId] = new AnthropicProvider({
        apiKey: env.ANTHROPIC_API_KEY,
      });
      return cachedProviders[modelId]!;
    }
    return null;
  };

  const server = new Hono();

  server.get("/api/health", (c) => {
    return c.json(getHealthStatus(env));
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

    const provider = resolveProvider(modelId);
    if (!provider) {
      const missingKey =
        modelId === "gemini-3.8-flash" ? "GEMINI_API_KEY" : "ANTHROPIC_API_KEY";
      return c.json(
        { error: `${missingKey} is not configured on the server.` },
        503,
      );
    }

    const modelConfig = getModelConfigs(env)[modelId];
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
