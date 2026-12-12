import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { serve } from "@hono/node-server";
import { Hono } from "hono";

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

export function getHealthStatus(env: NodeJS.ProcessEnv = process.env): HealthResponse {
  const geminiConfigured = Boolean(env.GEMINI_API_KEY?.trim());
  const anthropicConfigured = Boolean(env.ANTHROPIC_API_KEY?.trim());

  return {
    ok: geminiConfigured && anthropicConfigured,
    providers: {
      gemini: {
        configured: geminiConfigured,
        model: env.GEMINI_MODEL?.trim() || "gemini-3.8-flash",
      },
      anthropic: {
        configured: anthropicConfigured,
        model: env.CLAUDE_MODEL?.trim() || "claude-haiku-5-5",
      },
    },
  };
}

export const app = new Hono();

app.get("/api/health", (c) => {
  return c.json(getHealthStatus());
});

const isDirectRun =
  process.argv[1] !== undefined &&
  fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isDirectRun) {
  const port = Number(process.env.PORT) || 3001;
  serve({ fetch: app.fetch, port }, (info) => {
    console.log(`Doodle Duel API listening on http://localhost:${info.port}`);
  });
}
