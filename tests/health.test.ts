import { describe, expect, it } from "vitest";
import { ALL_MODEL_IDS, pickRandomDistinctPair } from "../shared/models";
import { app, getHealthStatus } from "../server/index";

describe("GET /api/health & model catalog", () => {
  it("reports provider status and 4-model catalog without leaking keys", () => {
    const status = getHealthStatus({
      GEMINI_API_KEY: "secret-gemini-value",
      ANTHROPIC_API_KEY: "",
    });

    expect(status.ok).toBe(false);
    expect(status.providers).toEqual({
      gemini: { configured: true, model: "gemini-3.8-flash" },
      anthropic: { configured: false, model: "claude-haiku-5-5" },
    });
    expect(status.models.map((m) => m.id)).toEqual([...ALL_MODEL_IDS]);
    expect(
      status.models.filter((m) => m.provider === "gemini").every((m) => m.configured),
    ).toBe(true);
    expect(
      status.models.filter((m) => m.provider === "anthropic").every((m) => !m.configured),
    ).toBe(true);
    expect(JSON.stringify(status)).not.toContain("secret-gemini-value");
  });

  it("responds with 200 JSON from the Hono app including models array", async () => {
    const res = await app.request("/api/health");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      providers: {
        gemini: { configured: boolean; model: string };
        anthropic: { configured: boolean; model: string };
      };
      models: Array<{ id: string; provider: string; configured: boolean }>;
    };
    expect(typeof body.ok).toBe("boolean");
    expect(typeof body.providers.gemini.model).toBe("string");
    expect(typeof body.providers.anthropic.model).toBe("string");
    expect(body.models).toHaveLength(4);
  });

  it("picks 2 distinct models uniformly via pickRandomDistinctPair", () => {
    const seenPairs = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const [a, b] = pickRandomDistinctPair(ALL_MODEL_IDS);
      expect(a).not.toBe(b);
      seenPairs.add(`${a}::${b}`);
    }
    // 4 models => 12 ordered pairs; 200 draws should hit virtually all of them
    expect(seenPairs.size).toBeGreaterThanOrEqual(8);
  });
});
