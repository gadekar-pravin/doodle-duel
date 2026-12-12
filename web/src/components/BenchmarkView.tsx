import { useEffect, useMemo, useState } from "react";
import {
  formatBenchmarkMarkdownTable,
  makeVisualScoreKey,
  summarizeBenchmarkRun,
  type BenchmarkModelId,
  type BenchmarkRunMeta,
  type BenchmarkTaskRecord,
  type BlindVisualScore,
  type BlindVisualScoresMap,
} from "../../../shared/benchmark";
import { SvgCanvas } from "./SvgCanvas";

interface BenchmarkListItem {
  runId: string;
  filename: string;
  startedAt: string;
  recordCount: number;
  meta: BenchmarkRunMeta;
}

interface BenchmarkDetailResponse {
  runId: string;
  meta: BenchmarkRunMeta;
  records: BenchmarkTaskRecord[];
}

function loadScores(runId: string): BlindVisualScoresMap {
  try {
    const raw = localStorage.getItem(`doodle-duel:benchmark-scores:${runId}`);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as BlindVisualScoresMap)
      : {};
  } catch {
    return {};
  }
}

function saveScores(runId: string, scores: BlindVisualScoresMap): void {
  try {
    localStorage.setItem(
      `doodle-duel:benchmark-scores:${runId}`,
      JSON.stringify(scores),
    );
  } catch {
    // Ignore storage quota errors
  }
}

function hashSeed(seedStr: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    hash ^= seedStr.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function deterministicShuffle<T>(items: readonly T[], seedStr: string): T[] {
  const out = [...items];
  let state = hashSeed(seedStr) || 1;
  for (let i = out.length - 1; i > 0; i--) {
    // Mulberry32 step for unbiased mixing across indices
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    const rand = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    const j = Math.floor(rand * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

function formatOutcomeBadge(rec: BenchmarkTaskRecord): {
  label: string;
  cls: string;
} {
  switch (rec.finalOutcome) {
    case "pass_attempt_1":
      return {
        label: "Pass A1",
        cls: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
      };
    case "pass_attempt_2":
      return {
        label: "Recovered A2",
        cls: "border-teal-400/40 bg-teal-500/15 text-teal-200",
      };
    case "failed":
      return {
        label: "Failed (2/2)",
        cls: "border-rose-500/40 bg-rose-500/15 text-rose-300",
      };
    case "provider_error":
      return {
        label: `Error (${rec.providerError?.category ?? "provider"})`,
        cls: "border-amber-500/40 bg-amber-500/15 text-amber-200",
      };
    default:
      return {
        label: rec.finalOutcome,
        cls: "border-slate-700 bg-slate-800 text-slate-300",
      };
  }
}

function fmtPct(rate: number | null): string {
  return rate === null ? "—" : `${Math.round(rate * 100)}%`;
}

export function BenchmarkView() {
  const [runs, setRuns] = useState<BenchmarkListItem[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [detail, setDetail] = useState<BenchmarkDetailResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [blindScoring, setBlindScoring] = useState<boolean>(false);
  const [scores, setScores] = useState<BlindVisualScoresMap>({});
  const [copiedMd, setCopiedMd] = useState<boolean>(false);

  // Fetch list of saved runs
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);

    fetch("/api/benchmarks", { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<{ runs: BenchmarkListItem[] }>;
      })
      .then((data) => {
        setRuns(data.runs);
        if (data.runs.length > 0) {
          setSelectedRunId((prev) => prev ?? data.runs[0]!.runId);
        }
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === "AbortError") return;
        setError(
          err instanceof Error ? err.message : "Failed to load benchmark runs.",
        );
      })
      .finally(() => setLoading(false));

    return () => controller.abort();
  }, []);

  // Fetch selected run detail
  useEffect(() => {
    if (!selectedRunId) {
      setDetail(null);
      return;
    }
    const controller = new AbortController();
    setScores(loadScores(selectedRunId));

    fetch(`/api/benchmarks/${encodeURIComponent(selectedRunId)}`, {
      signal: controller.signal,
    })
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json() as Promise<BenchmarkDetailResponse>;
      })
      .then((data) => setDetail(data))
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === "AbortError") return;
        setError(
          err instanceof Error
            ? err.message
            : "Failed to load benchmark run detail.",
        );
      });

    return () => controller.abort();
  }, [selectedRunId]);

  const summaries = useMemo(() => {
    if (!detail) return [];
    return summarizeBenchmarkRun(detail.meta, detail.records, scores);
  }, [detail, scores]);

  const groupedRows = useMemo(() => {
    if (!detail) return [];
    const map = new Map<
      string,
      {
        rowKey: string;
        taskId: string;
        runIndex: number;
        category: string;
        prompt: string;
        byModel: Partial<Record<BenchmarkModelId, BenchmarkTaskRecord>>;
      }
    >();

    for (const rec of detail.records) {
      const rowKey = `${rec.taskId}:${rec.runIndex}`;
      let row = map.get(rowKey);
      if (!row) {
        row = {
          rowKey,
          taskId: rec.taskId,
          runIndex: rec.runIndex,
          category: rec.category,
          prompt: rec.prompt,
          byModel: {},
        };
        map.set(rowKey, row);
      }
      row.byModel[rec.modelId] = rec;
    }

    return [...map.values()].sort((a, b) =>
      a.taskId === b.taskId
        ? a.runIndex - b.runIndex
        : a.taskId.localeCompare(b.taskId),
    );
  }, [detail]);

  const handleScore = (
    taskId: string,
    runIndex: number,
    modelId: BenchmarkModelId,
    value: BlindVisualScore,
  ) => {
    if (!selectedRunId) return;
    const key = makeVisualScoreKey(taskId, runIndex, modelId);
    const next: BlindVisualScoresMap = { ...scores };
    if (next[key] === value) {
      delete next[key];
    } else {
      next[key] = value;
    }
    setScores(next);
    saveScores(selectedRunId, next);
  };

  const handleClearScores = () => {
    if (!selectedRunId) return;
    setScores({});
    saveScores(selectedRunId, {});
  };

  const handleCopyMarkdown = async () => {
    if (summaries.length === 0) return;
    const md = formatBenchmarkMarkdownTable(summaries);
    try {
      await navigator.clipboard.writeText(md);
      setCopiedMd(true);
      setTimeout(() => setCopiedMd(false), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  const totalPossible = detail?.records.length ?? 0;
  const totalScored = useMemo(() => {
    if (!detail) return 0;
    let count = 0;
    for (const rec of detail.records) {
      const key = makeVisualScoreKey(rec.taskId, rec.runIndex, rec.modelId);
      const val = scores[key];
      if (val === 0 || val === 1 || val === 2) count++;
    }
    return count;
  }, [detail, scores]);

  if (loading) {
    return (
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-8 text-center text-sm text-slate-400">
        Loading saved benchmark runs...
      </div>
    );
  }

  if (error) {
    return (
      <div
        role="alert"
        className="rounded-xl border border-rose-500/40 bg-rose-950/30 p-6 text-sm text-rose-200"
      >
        Failed to load benchmarks: {error}
      </div>
    );
  }

  if (runs.length === 0) {
    return (
      <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-8 text-center space-y-3">
        <p className="text-xs font-semibold uppercase tracking-widest text-cyan-400">
          Baseline Benchmark Gallery
        </p>
        <h2 className="text-xl font-bold text-slate-100">
          No Saved Benchmark Runs Found
        </h2>
        <p className="mx-auto max-w-lg text-sm text-slate-400">
          Run{" "}
          <code className="rounded bg-slate-950 px-1.5 py-0.5 text-cyan-300">
            npm run benchmark
          </code>{" "}
          in your terminal to execute all 12 baseline tasks across the
          configured models and save JSONL logs in{" "}
          <code className="rounded bg-slate-950 px-1.5 py-0.5 text-slate-300">
            benchmarks/results/
          </code>
          .
        </p>
      </section>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header & Controls */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <label
            htmlFor="benchmark-run-select"
            className="text-xs font-semibold uppercase tracking-wider text-slate-400"
          >
            Saved Run
          </label>
          <select
            id="benchmark-run-select"
            value={selectedRunId ?? ""}
            onChange={(e) => setSelectedRunId(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 font-mono text-xs text-slate-200 focus:border-cyan-400 focus:outline-none"
          >
            {runs.map((r) => (
              <option key={r.runId} value={r.runId}>
                {r.runId} ({r.recordCount} records)
              </option>
            ))}
          </select>

          {detail ? (
            <span className="text-xs text-slate-400">
              prompt <span className="font-mono text-slate-300">{detail.meta.promptVersion}</span>{" "}
              · mode <span className="font-mono text-slate-300">{detail.meta.jsonMode}</span>{" "}
              · max {detail.meta.maxOutputTokens} tok
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-200">
            <input
              type="checkbox"
              checked={blindScoring}
              onChange={(e) => setBlindScoring(e.target.checked)}
              className="h-4 w-4 rounded"
            />
            <span>Blind 0/1/2 Scoring Mode</span>
          </label>

          {totalScored > 0 ? (
            <button
              type="button"
              onClick={handleClearScores}
              className="text-xs text-slate-400 underline underline-offset-2 hover:text-slate-200"
            >
              Clear Scores ({totalScored}/{totalPossible})
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => void handleCopyMarkdown()}
            disabled={summaries.length === 0}
            className="rounded-lg border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs font-semibold text-cyan-200 transition-colors hover:bg-cyan-500/25 disabled:opacity-40"
          >
            {copiedMd ? "Copied Markdown!" : "Copy Markdown Table"}
          </button>
        </div>
      </section>

      {/* Summary Metrics Table (hidden while Blind Scoring is active so identities don't spoil scoring) */}
      {!blindScoring && summaries.length > 0 ? (
        <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/60">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 px-4 py-3">
            <h2 className="text-sm font-bold text-slate-100">
              Baseline Metrics Summary
            </h2>
            <p className="text-xs text-slate-400">
              Automated columns measure JSON/schema/constraint compliance; Blind
              Visual Avg is manual (0 = unrecognizable, 1 = partial, 2 = accurate).
            </p>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-800 bg-slate-950/60 text-[11px] uppercase tracking-wider text-slate-400">
                  <th className="px-4 py-2.5">Model</th>
                  <th className="px-3 py-2.5">Validated Success</th>
                  <th className="px-3 py-2.5">Raw JSON (A1 / Final)</th>
                  <th className="px-3 py-2.5">Schema (A1 / Final)</th>
                  <th className="px-3 py-2.5">Retry Recovery</th>
                  <th className="px-3 py-2.5">Avg TTFS</th>
                  <th className="px-3 py-2.5">Med / Max Latency</th>
                  <th className="px-3 py-2.5">Cost (Tokens, tok/s)</th>
                  <th className="px-3 py-2.5">Blind Visual (0–2)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80 font-mono text-slate-200">
                {summaries.map((s) => (
                  <tr key={s.modelId} className="hover:bg-slate-800/30">
                    <td className="px-4 py-3 font-sans">
                      <div className="font-semibold text-white">
                        {s.displayName}
                      </div>
                      <div className="font-mono text-[11px] text-slate-400">
                        {s.modelName}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      <span className="font-semibold text-emerald-300">
                        {s.validatedSuccessCount}/{s.completedTasks}
                      </span>{" "}
                      ({fmtPct(s.validatedSuccessRate)})
                      {s.providerErrors > 0 ? (
                        <div className="text-[10px] text-amber-300">
                          +{s.providerErrors} transport err
                        </div>
                      ) : null}
                    </td>
                    <td className="px-3 py-3">
                      {fmtPct(s.rawJsonAttempt1Rate)} /{" "}
                      {fmtPct(s.rawJsonFinalRate)}
                    </td>
                    <td className="px-3 py-3">
                      {fmtPct(s.schemaValidAttempt1Rate)} /{" "}
                      {fmtPct(s.schemaValidFinalRate)}
                    </td>
                    <td className="px-3 py-3">
                      {s.retryRecoveredCount}/{s.retriesInitiated}
                    </td>
                    <td className="px-3 py-3">
                      {s.avgTtfsMs !== null ? `${s.avgTtfsMs} ms` : "—"}
                    </td>
                    <td className="px-3 py-3">
                      {s.medianLatencyMs !== null && s.maxLatencyMs !== null
                        ? `${s.medianLatencyMs} / ${s.maxLatencyMs} ms`
                        : "—"}
                    </td>
                    <td className="px-3 py-3">
                      <div>
                        {s.totalCostUsd !== null
                          ? `$${s.totalCostUsd.toFixed(4)}`
                          : "n/a"}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        {s.totalTokens !== null
                          ? `${(s.totalTokens / 1000).toFixed(1)}k tok`
                          : "n/a"}
                        {s.tokensPerSec !== null ? `, ${s.tokensPerSec} t/s` : ""}
                      </div>
                    </td>
                    <td className="px-3 py-3">
                      {s.blindVisualAvg !== null ? (
                        <span className="font-semibold text-cyan-300">
                          {s.blindVisualAvg.toFixed(2)}/2.0{" "}
                          <span className="text-[10px] text-slate-400">
                            ({s.blindVisualCount})
                          </span>
                        </span>
                      ) : (
                        <span className="text-slate-500">—/2.0</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : blindScoring ? (
        <div className="rounded-xl border border-cyan-500/30 bg-cyan-950/20 px-4 py-3 text-xs text-cyan-200">
          <strong>Blind Scoring Active:</strong> Left/right model order is
          shuffled per row and model identities/metrics are hidden. Score each
          drawing <strong>0</strong> (unrecognizable), <strong>1</strong>{" "}
          (recognizable with missing details), or <strong>2</strong> (accurate),
          then uncheck Blind Scoring Mode to reveal the summary table and copy
          Markdown. ({totalScored}/{totalPossible} scored)
        </div>
      ) : null}

      {/* 12-Row Side-by-Side SVG Thumbnail Gallery */}
      <section className="space-y-4">
        {groupedRows.map((row) => {
          const orderedIds: BenchmarkModelId[] = [
            ...Object.keys(detail?.meta.models ?? {}).filter(
              (id) => id in row.byModel,
            ),
            ...Object.keys(row.byModel).filter(
              (id) => !(id in (detail?.meta.models ?? {})),
            ),
          ];
          const order = blindScoring
            ? deterministicShuffle(
                orderedIds,
                `${selectedRunId}:${row.taskId}:${row.runIndex}`,
              )
            : orderedIds;

          return (
            <article
              key={row.rowKey}
              className="space-y-3 rounded-xl border border-slate-800 bg-slate-900/60 p-4"
            >
              <header className="flex flex-wrap items-baseline justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs font-bold text-cyan-300">
                    {row.taskId}
                  </span>
                  <span className="rounded-full border border-slate-700 px-2 py-0.5 text-[11px] text-slate-400">
                    {row.category}
                  </span>
                  <h3 className="text-sm font-semibold text-slate-100">
                    {row.prompt}
                  </h3>
                </div>
                {detail && detail.meta.runsPerTask > 1 ? (
                  <span className="font-mono text-xs text-slate-500">
                    Run #{row.runIndex}
                  </span>
                ) : null}
              </header>

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                {order.map((modelId, idx) => {
                  const rec = row.byModel[modelId];
                  const slotLabel = `Option ${String.fromCharCode(65 + idx)}`;
                  const scoreKey = makeVisualScoreKey(
                    row.taskId,
                    row.runIndex,
                    modelId,
                  );
                  const currentScore = scores[scoreKey];

                  if (!rec) {
                    return (
                      <div
                        key={modelId}
                        className="flex items-center justify-center rounded-lg border border-dashed border-slate-800 p-6 text-xs text-slate-500"
                      >
                        No result recorded
                      </div>
                    );
                  }

                  const badge = formatOutcomeBadge(rec);
                  const shapes = rec.finalDrawing
                    ? rec.finalDrawing.shapes.map((shape, index) => ({
                        index,
                        shape,
                      }))
                    : [];

                  return (
                    <div
                      key={modelId}
                      className="flex flex-col gap-2.5 rounded-lg border border-slate-800 bg-slate-950/50 p-3"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-slate-200">
                          {blindScoring
                            ? slotLabel
                            : detail?.meta.models[modelId]?.displayName ?? modelId}
                        </span>
                        {!blindScoring ? (
                          <div className="flex items-center gap-2">
                            <span
                              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.cls}`}
                            >
                              {badge.label}
                            </span>
                            <span className="font-mono text-[11px] text-slate-400">
                              {rec.totalLatencyMs}ms
                              {rec.estimatedCostUsd !== null
                                ? ` · $${rec.estimatedCostUsd.toFixed(4)}`
                                : ""}
                            </span>
                          </div>
                        ) : null}
                      </div>

                      <div className="mx-auto w-full max-w-72">
                        <SvgCanvas
                          shapes={shapes}
                          background={rec.finalDrawing?.background ?? "#FFFFFF"}
                          title={rec.finalDrawing?.title ?? row.prompt}
                          emptyLabel={
                            rec.finalOutcome === "failed"
                              ? "Validation failed (no valid drawing)"
                              : rec.finalOutcome === "provider_error"
                                ? "Provider error"
                                : "Empty drawing"
                          }
                        />
                      </div>

                      {!blindScoring &&
                      rec.finalOutcome === "failed" &&
                      rec.attempts.at(-1)?.errors[0] ? (
                        <p className="truncate font-mono text-[11px] text-rose-300">
                          &gt; {rec.attempts.at(-1)!.errors[0]!.path}:{" "}
                          {rec.attempts.at(-1)!.errors[0]!.message}
                        </p>
                      ) : null}

                      {/* 0 / 1 / 2 Visual Quality Scorer */}
                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="text-[11px] text-slate-400">
                          {blindScoring
                            ? "Blind visual score:"
                            : "Blind score (enable Blind Mode to edit):"}
                        </span>
                        <div
                          className="inline-flex gap-1"
                          role="group"
                          aria-label={`Visual quality score for ${row.taskId} ${blindScoring ? slotLabel : modelId}`}
                        >
                          {(
                            [
                              { val: 0, title: "0 — Unrecognizable" },
                              { val: 1, title: "1 — Recognizable, missing details" },
                              { val: 2, title: "2 — Recognizable & accurate" },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.val}
                              type="button"
                              disabled={!blindScoring}
                              title={
                                blindScoring
                                  ? opt.title
                                  : "Enable Blind 0/1/2 Scoring Mode to score blind"
                              }
                              aria-pressed={currentScore === opt.val}
                              onClick={() =>
                                handleScore(
                                  row.taskId,
                                  row.runIndex,
                                  modelId,
                                  opt.val,
                                )
                              }
                              className={`h-6 w-8 rounded border font-mono text-xs font-bold transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                                currentScore === opt.val
                                  ? "border-cyan-400 bg-cyan-500/25 text-cyan-200"
                                  : "border-slate-700 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-200"
                              }`}
                            >
                              {opt.val}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </article>
          );
        })}
      </section>
    </div>
  );
}
