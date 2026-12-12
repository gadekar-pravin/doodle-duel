export function BenchmarkView() {
  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900/60 p-8 text-center space-y-3">
      <p className="text-xs font-semibold uppercase tracking-widest text-cyan-400">
        Phase 4 — Baseline Benchmark Suite
      </p>
      <h2 className="text-xl font-bold text-slate-100">
        12-Task Benchmark Gallery
      </h2>
      <p className="mx-auto max-w-lg text-sm text-slate-400">
        Run <code className="rounded bg-slate-950 px-1.5 py-0.5 text-cyan-300">npm run benchmark</code> in
        Phase 4 to populate saved JSONL runs in{" "}
        <code className="rounded bg-slate-950 px-1.5 py-0.5 text-slate-300">benchmarks/results/</code>{" "}
        with metrics, side-by-side SVG thumbnails, and blind 0/1/2 visual scoring.
      </p>
    </section>
  );
}
