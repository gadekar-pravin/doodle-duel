import { describe, expect, it } from "vitest";
import { app, getHealthStatus } from "../server/index";

describe("GET /api/health", () => {
  it("reports provider status and default model IDs without leaking keys", () => {
    const status = getHealthStatus({
      GEMINI_API_KEY: "secret-gemini-value",
      ANTHROPIC_API_KEY: "",
    });

    expect(status).toEqual({
      ok: false,
      providers: {
        gemini: { configured: true, model: "gemini-3.8-flash" },
        anthropic: { configured: false, model: "claude-haiku-5-5" },
      },
    });
    expect(JSON.stringify(status)).not.toContain("secret-gemini-value");
  });

  it("responds with 200 JSON from the Hono app", async () => {
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      providers: {
        gemini: { configured: boolean; model: string };
        anthropic: { configured: boolean; model: string };
      };
    };
    expect(typeof body.ok).toBe("boolean");
    expect(typeof body.providers.gemini.model).toBe("string");
    expect(typeof body.providers.anthropic.model).toBe("string");
  });
});
