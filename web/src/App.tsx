import { useEffect, useState } from "react";

interface HealthResponse {
  ok: boolean;
  providers: {
    gemini: { configured: boolean; model: string };
    anthropic: { configured: boolean; model: string };
  };
}

export function App() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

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
        setError(err instanceof Error ? err.message : "Failed to reach API");
      });

    return () => controller.abort();
  }, []);

  return (
    <main className="mx-auto flex min-h-screen max-w-4xl flex-col gap-6 px-6 py-12">
      <header className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-widest text-cyan-400">
          Phase 0 Scaffold
        </p>
        <h1 className="text-3xl font-bold tracking-tight">Doodle Duel</h1>
        <p className="text-slate-400">
          Two language models. One prompt. Watch them draw in JSON.
        </p>
      </header>

      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-5">
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-wider text-slate-300">
          API Health
        </h2>
        {error ? (
          <p className="text-sm text-rose-400">API unavailable: {error}</p>
        ) : !health ? (
          <p className="text-sm text-slate-400">Checking /api/health...</p>
        ) : (
          <div className="space-y-2 text-sm">
            <p className={health.ok ? "text-emerald-400" : "text-amber-300"}>
              {health.ok
                ? "Both providers configured."
                : "Missing API keys. Copy .env.example to .env and add GEMINI_API_KEY and ANTHROPIC_API_KEY."}
            </p>
            <ul className="space-y-1 text-slate-300">
              <li>
                Gemini ({health.providers.gemini.model}):{" "}
                <span className="font-mono">
                  {health.providers.gemini.configured ? "configured" : "missing"}
                </span>
              </li>
              <li>
                Anthropic ({health.providers.anthropic.model}):{" "}
                <span className="font-mono">
                  {health.providers.anthropic.configured ? "configured" : "missing"}
                </span>
              </li>
            </ul>
          </div>
        )}
      </section>
    </main>
  );
}
