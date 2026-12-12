import { useEffect, useState } from "react";
import { MODEL_CATALOG, type PublicModelInfo } from "../../shared/models";
import { Arena } from "./components/Arena";
import { BenchmarkView } from "./components/BenchmarkView";

interface HealthResponse {
  ok: boolean;
  providers: {
    gemini: { configured: boolean; model: string };
    anthropic: { configured: boolean; model: string };
  };
  models?: PublicModelInfo[];
}

const FALLBACK_MODELS: PublicModelInfo[] = MODEL_CATALOG.map((spec) => ({
  id: spec.id,
  provider: spec.provider,
  modelName: spec.defaultModelName,
  displayName: spec.displayName,
  configured: false,
}));

type ActiveTab = "arena" | "benchmark";

export function App() {
  const [tab, setTab] = useState<ActiveTab>("arena");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    fetch("/api/health", { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<HealthResponse>;
      })
      .then((data) => setHealth(data))
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === "AbortError") return;
        setHealthError(err instanceof Error ? err.message : "Failed to reach API");
      });

    return () => controller.abort();
  }, []);

  const healthBadge = healthError
    ? { label: "API Offline", cls: "border-rose-500/40 bg-rose-500/15 text-rose-300" }
    : !health
      ? { label: "Health: ...", cls: "border-slate-700 bg-slate-800 text-slate-400" }
      : health.ok
        ? { label: "Health: OK", cls: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300" }
        : { label: "Keys Missing", cls: "border-amber-500/40 bg-amber-500/15 text-amber-200" };

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Top Bar */}
      <header className="sticky top-0 z-20 border-b border-slate-800/90 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-baseline gap-3">
            <h1 className="text-base font-extrabold tracking-tight text-white sm:text-lg">
              DOODLE DUEL
            </h1>
            <span className="hidden text-xs text-slate-400 sm:inline">
              Watch LLMs draw in JSON
            </span>
          </div>

          <div className="flex items-center gap-3">
            <nav
              aria-label="Primary views"
              className="inline-flex rounded-lg border border-slate-800 bg-slate-900 p-0.5 text-xs"
            >
              <button
                type="button"
                onClick={() => setTab("arena")}
                aria-current={tab === "arena" ? "page" : undefined}
                className={`rounded-md px-3 py-1 font-semibold transition-colors ${
                  tab === "arena"
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Arena
              </button>
              <button
                type="button"
                onClick={() => setTab("benchmark")}
                aria-current={tab === "benchmark" ? "page" : undefined}
                className={`rounded-md px-3 py-1 font-semibold transition-colors ${
                  tab === "benchmark"
                    ? "bg-slate-800 text-white"
                    : "text-slate-400 hover:text-slate-200"
                }`}
              >
                Benchmark
              </button>
            </nav>

            <span
              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${healthBadge.cls}`}
            >
              {healthBadge.label}
            </span>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto max-w-6xl space-y-5 px-4 py-5 sm:px-6">
        {/* Preflight API Key / Server Health Banner */}
        {healthError ? (
          <div
            role="alert"
            className="rounded-xl border border-rose-500/40 bg-rose-950/40 px-4 py-3 text-xs text-rose-200"
          >
            <strong>API server unreachable ({healthError}).</strong> Start the app
            with <code className="rounded bg-slate-950 px-1.5 py-0.5">npm run dev</code>{" "}
            so both the Hono proxy and Vite dev server are running.
          </div>
        ) : health && !health.ok ? (
          <div
            role="alert"
            className="rounded-xl border border-amber-500/40 bg-amber-950/30 px-4 py-3 text-xs text-amber-100 space-y-1"
          >
            <p className="font-semibold">
              Missing API keys — copy{" "}
              <code className="rounded bg-slate-950 px-1 py-0.5">.env.example</code>{" "}
              to <code className="rounded bg-slate-950 px-1 py-0.5">.env</code> and
              restart the server:
            </p>
            <p className="font-mono text-[11px] text-amber-200/90">
              GEMINI_API_KEY ({health.providers.gemini.model}):{" "}
              {health.providers.gemini.configured ? "configured" : "MISSING"} ·
              ANTHROPIC_API_KEY ({health.providers.anthropic.model}):{" "}
              {health.providers.anthropic.configured ? "configured" : "MISSING"}
            </p>
          </div>
        ) : null}

        {tab === "arena" ? (
          <Arena models={health?.models ?? FALLBACK_MODELS} />
        ) : (
          <BenchmarkView />
        )}
      </main>
    </div>
  );
}
