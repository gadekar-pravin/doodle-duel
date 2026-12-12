import { useEffect, useState } from "react";
import { MODEL_CATALOG, type PublicModelInfo } from "../../shared/models";
import { Arena } from "./components/Arena";
import { BenchmarkView } from "./components/BenchmarkView";
import { useVoteRecord, type VoteTally } from "./hooks/useVoteRecord";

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

function RecordStrip({
  tally,
  onClear,
}: {
  tally: VoteTally;
  onClear: () => void;
}) {
  const leaderWins = tally.items[0]?.wins ?? 0;
  const leaderIsUnique =
    leaderWins > 0 && (tally.items[1]?.wins ?? 0) < leaderWins;

  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono text-xs text-muted">
      <span className="uppercase tracking-[0.08em]">Record</span>
      {tally.total === 0 ? (
        <span>No votes yet</span>
      ) : (
        <>
          {tally.items.map((item, idx) => (
            <span
              key={item.id}
              className={
                idx === 0 && leaderIsUnique
                  ? "font-semibold text-corner-a"
                  : "text-paper"
              }
            >
              {item.label} {item.wins}
            </span>
          ))}
          <span>Ties {tally.ties}</span>
          <button
            type="button"
            onClick={onClear}
            title="Clear saved blind votes"
            className="min-h-11 cursor-pointer px-1.5 text-muted underline hover:text-paper"
          >
            Clear
          </button>
        </>
      )}
    </div>
  );
}

export function App() {
  const [tab, setTab] = useState<ActiveTab>("arena");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [healthError, setHealthError] = useState<string | null>(null);

  const models = health?.models ?? FALLBACK_MODELS;
  const { tally, recordVote, clearVotes } = useVoteRecord(models);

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
    ? { label: "API offline", cls: "text-coral", dot: "bg-coral" }
    : !health
      ? { label: "Checking API", cls: "text-muted", dot: "bg-muted" }
      : health.ok
        ? { label: "API OK", cls: "text-ok", dot: "bg-ok" }
        : { label: "Keys missing", cls: "text-corner-a", dot: "bg-corner-a" };

  const navButtonCls = (active: boolean) =>
    `min-h-11 cursor-pointer border px-[18px] font-display text-base uppercase tracking-[0.06em] ${
      active
        ? "border-paper bg-paper text-ink"
        : "border-line-strong bg-transparent text-paper hover:border-paper"
    }`;

  return (
    <div
      className={`min-h-screen ${tab === "arena" ? "fit:flex fit:h-dvh fit:flex-col" : ""}`}
    >
      <header className="z-20 border-b border-line bg-ink md:sticky md:top-0">
        <div className="mx-auto flex max-w-[1320px] flex-wrap items-center justify-between gap-x-6 gap-y-3 px-6 py-3">
          <div className="flex items-baseline gap-3.5">
            <span className="font-display text-[28px] tracking-[0.02em]">
              DOODLE <span className="text-corner-a">DUEL</span>
            </span>
            <span className="text-sm text-muted">Watch LLMs draw in JSON</span>
          </div>

          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            <RecordStrip tally={tally} onClear={clearVotes} />

            <nav aria-label="Primary views" className="flex gap-1">
              <button
                type="button"
                onClick={() => setTab("arena")}
                aria-current={tab === "arena" ? "page" : undefined}
                className={navButtonCls(tab === "arena")}
              >
                Arena
              </button>
              <button
                type="button"
                onClick={() => setTab("benchmark")}
                aria-current={tab === "benchmark" ? "page" : undefined}
                className={navButtonCls(tab === "benchmark")}
              >
                Benchmark
              </button>
            </nav>

            <span
              className={`inline-flex items-center gap-2 font-mono text-xs ${healthBadge.cls}`}
            >
              <span
                aria-hidden="true"
                className={`h-2 w-2 rounded-full ${healthBadge.dot}`}
              />
              {healthBadge.label}
            </span>
          </div>
        </div>
      </header>

      <main
        className={`mx-auto w-full max-w-[1320px] space-y-5 px-6 pt-5 pb-12 ${
          tab === "arena" ? "fit:flex fit:min-h-0 fit:flex-1 fit:flex-col fit:pt-4 fit:pb-4" : ""
        }`}
      >
        {healthError ? (
          <div
            role="alert"
            className="border border-coral bg-panel px-4 py-3 text-sm text-paper"
          >
            <strong className="text-coral">
              API server unreachable ({healthError}).
            </strong>{" "}
            Start the app with{" "}
            <code className="bg-ink px-1.5 py-0.5 font-mono text-xs">npm run dev</code>{" "}
            so both the Hono proxy and Vite dev server are running.
          </div>
        ) : health && !health.ok ? (
          <div
            role="alert"
            className="space-y-1 border border-coral bg-panel px-4 py-3 text-sm text-paper"
          >
            <p className="font-semibold">
              <span className="text-coral">Missing API keys.</span> Copy{" "}
              <code className="bg-ink px-1 py-0.5 font-mono text-xs">.env.example</code>{" "}
              to <code className="bg-ink px-1 py-0.5 font-mono text-xs">.env</code> and
              restart the server:
            </p>
            <p className="font-mono text-xs text-muted">
              GEMINI_API_KEY ({health.providers.gemini.model}):{" "}
              {health.providers.gemini.configured ? "configured" : "MISSING"} ·
              ANTHROPIC_API_KEY ({health.providers.anthropic.model}):{" "}
              {health.providers.anthropic.configured ? "configured" : "MISSING"}
            </p>
          </div>
        ) : null}

        {tab === "arena" ? (
          <Arena models={models} onRecordVote={recordVote} />
        ) : (
          <BenchmarkView />
        )}
      </main>
    </div>
  );
}
