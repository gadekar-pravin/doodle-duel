import { useEffect, useId, useRef, useState } from "react";
import type {
  AttemptSnapshot,
  ModelStreamState,
  PreviewShapeEntry,
} from "../hooks/useDrawStream";
import { buildExportSvgString, downloadSvgFile } from "../utils/svg-export";

export interface InspectorStripProps {
  stream: ModelStreamState;
  viewedAttempt: 1 | 2;
  onSelectAttempt: (attempt: 1 | 2) => void;
  displayedShapes: readonly PreviewShapeEntry[];
  displayedBackground: string | null;
  displayedTitle?: string;
  scrubCount: number;
  onScrubChange: (count: number) => void;
  highlightedIndex: number | null;
  onHoverShape: (index: number | null) => void;
  hideMetrics: boolean;
  showLiveStream?: boolean;
  exportBaseName: string;
}

function formatStatusBadge(status: ModelStreamState["status"]): {
  label: string;
  className: string;
  pulsing: boolean;
} {
  switch (status) {
    case "streaming_1":
      return {
        label: "Streaming Attempt 1...",
        className: "border-cyan-500/40 bg-cyan-500/15 text-cyan-300",
        pulsing: true,
      };
    case "retrying_2":
      return {
        label: "Attempt 1 Failed → Retrying...",
        className: "border-amber-500/40 bg-amber-500/15 text-amber-300",
        pulsing: true,
      };
    case "pass_attempt_1":
      return {
        label: "Attempt 1 Valid",
        className: "border-emerald-500/40 bg-emerald-500/15 text-emerald-300",
        pulsing: false,
      };
    case "pass_attempt_2":
      return {
        label: "Recovered on Attempt 2",
        className: "border-teal-400/40 bg-teal-500/15 text-teal-200",
        pulsing: false,
      };
    case "failed":
      return {
        label: "Failed (2/2)",
        className: "border-rose-500/40 bg-rose-500/15 text-rose-300",
        pulsing: false,
      };
    case "provider_error":
      return {
        label: "Provider Error",
        className: "border-rose-500/40 bg-rose-500/15 text-rose-300",
        pulsing: false,
      };
    case "stopped":
      return {
        label: "Stopped",
        className: "border-slate-600 bg-slate-800/80 text-slate-300",
        pulsing: false,
      };
    case "idle":
    default:
      return {
        label: "Ready",
        className: "border-slate-700 bg-slate-800/70 text-slate-400",
        pulsing: false,
      };
  }
}

function formatCost(cost: number | null): string {
  if (cost === null) return "n/a";
  if (cost < 0.0001 && cost > 0) return "<$0.0001";
  return `$${cost.toFixed(4)}`;
}

function sumTokens(snapshot: AttemptSnapshot | null): string {
  if (!snapshot) return "—";
  const { promptTokens, completionTokens, thinkingTokens } = snapshot.metrics;
  if (promptTokens === null || completionTokens === null) return "unknown tok";
  const thinkPart =
    thinkingTokens !== null && thinkingTokens > 0
      ? ` (${thinkingTokens} think)`
      : "";
  return `${promptTokens} in / ${completionTokens} out${thinkPart}`;
}

export function InspectorStrip({
  stream,
  viewedAttempt,
  onSelectAttempt,
  displayedShapes,
  displayedBackground,
  displayedTitle,
  scrubCount,
  onScrubChange,
  highlightedIndex,
  onHoverShape,
  hideMetrics,
  showLiveStream = false,
  exportBaseName,
}: InspectorStripProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const scrubberId = useId();
  const streamPreRef = useRef<HTMLPreElement | null>(null);
  const pinnedToBottomRef = useRef(true);

  const isStreaming =
    stream.status === "streaming_1" || stream.status === "retrying_2";
  const hasRetry =
    stream.attempt1 !== null &&
    (stream.attempt2 !== null || stream.currentAttempt === 2);

  const activeSnapshot: AttemptSnapshot | null =
    viewedAttempt === 1 ? stream.attempt1 : stream.attempt2;

  const badge = formatStatusBadge(stream.status);
  const rawJsonText =
    activeSnapshot?.rawOutput ??
    (viewedAttempt === stream.currentAttempt ? stream.liveRawOutput : "");

  const isViewingLiveAttempt =
    isStreaming && viewedAttempt === stream.currentAttempt;

  useEffect(() => {
    pinnedToBottomRef.current = true;
  }, [viewedAttempt]);

  useEffect(() => {
    if (!showLiveStream || !pinnedToBottomRef.current) return;
    const el = streamPreRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [rawJsonText, showLiveStream, viewedAttempt]);

  const handleStreamScroll = () => {
    const el = streamPreRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    pinnedToBottomRef.current = distanceFromBottom <= 24;
  };

  const errors = activeSnapshot?.errors ?? [];
  const warnings = activeSnapshot?.warnings ?? [];

  const handleExportSvg = () => {
    if (displayedShapes.length === 0) return;
    const svg = buildExportSvgString({
      title: displayedTitle,
      background: displayedBackground,
      shapes: displayedShapes.slice(0, scrubCount).map((e) => e.shape),
    });
    downloadSvgFile(`${exportBaseName}-a${viewedAttempt}.svg`, svg);
  };

  const handleCopyJson = async () => {
    if (!rawJsonText) return;
    try {
      await navigator.clipboard.writeText(rawJsonText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable
    }
  };

  // Compute aggregate metrics across completed attempts
  const completedAttempts = [stream.attempt1, stream.attempt2].filter(
    (a): a is AttemptSnapshot => a !== null,
  );
  const totalCost =
    completedAttempts.length > 0 &&
    completedAttempts.every((a) => a.metrics.estimatedCostUsd !== null)
      ? completedAttempts.reduce(
          (acc, a) => acc + (a.metrics.estimatedCostUsd ?? 0),
          0,
        )
      : null;

  return (
    <div className="space-y-3 rounded-lg border border-slate-800 bg-slate-900/70 p-3 text-xs">
      {/* Row 1: Layer replay scrubber (post-completion) & Attempt 1 <-> 2 diff toggle */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        {!isStreaming && displayedShapes.length > 1 ? (
          <div className="flex flex-1 items-center gap-2 min-w-44">
            <label
              htmlFor={scrubberId}
              className="shrink-0 font-medium text-slate-400"
            >
              Layers
            </label>
            <input
              id={scrubberId}
              type="range"
              min={1}
              max={displayedShapes.length}
              value={Math.min(scrubCount, displayedShapes.length)}
              onChange={(e) => onScrubChange(Number(e.target.value))}
              className="h-1.5 w-full cursor-pointer"
            />
            <span className="shrink-0 font-mono text-slate-300 tabular-nums">
              {Math.min(scrubCount, displayedShapes.length)}/{displayedShapes.length}
            </span>
          </div>
        ) : (
          <span className="font-mono text-slate-400">
            {displayedShapes.length} shape{displayedShapes.length === 1 ? "" : "s"}
          </span>
        )}

        {hasRetry ? (
          <div
            className="inline-flex rounded-md border border-slate-700 bg-slate-950 p-0.5"
            role="group"
            aria-label="Compare validation attempts"
          >
            <button
              type="button"
              onClick={() => onSelectAttempt(1)}
              aria-pressed={viewedAttempt === 1}
              className={`rounded px-2 py-0.5 font-medium transition-colors ${
                viewedAttempt === 1
                  ? "bg-rose-500/20 text-rose-200"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Attempt 1 (Failed)
            </button>
            <button
              type="button"
              onClick={() => onSelectAttempt(2)}
              aria-pressed={viewedAttempt === 2}
              className={`rounded px-2 py-0.5 font-medium transition-colors ${
                viewedAttempt === 2
                  ? stream.status === "pass_attempt_2"
                    ? "bg-emerald-500/20 text-emerald-200"
                    : "bg-cyan-500/20 text-cyan-200"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              {stream.status === "retrying_2"
                ? "Attempt 2 (Live)"
                : stream.status === "pass_attempt_2"
                  ? "Attempt 2 (Healed)"
                  : stream.status === "stopped"
                    ? "Attempt 2 (Stopped)"
                    : stream.status === "provider_error"
                      ? "Attempt 2 (Error)"
                      : "Attempt 2 (Failed)"}
            </button>
          </div>
        ) : null}
      </div>

      {/* Row 2: Status pill + metrics (hidden in Blind Mode until reveal) */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span
          aria-live="polite"
          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-semibold ${badge.className}`}
        >
          {badge.pulsing ? (
            <span className="h-1.5 w-1.5 rounded-full bg-current status-pulse" />
          ) : null}
          {badge.label}
        </span>

        {hideMetrics ? (
          <span className="text-slate-500 italic">metrics hidden (Blind Mode)</span>
        ) : activeSnapshot ? (
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
            <span>
              TTFS{" "}
              <strong className="text-slate-200">
                {activeSnapshot.metrics.ttfsMs !== null
                  ? `${activeSnapshot.metrics.ttfsMs}ms`
                  : "—"}
              </strong>
            </span>
            <span>
              Total{" "}
              <strong className="text-slate-200">
                {stream.totalLatencyMs ?? activeSnapshot.metrics.latencyMs}ms
              </strong>
            </span>
            <span>{sumTokens(activeSnapshot)}</span>
            <span>
              Cost <strong className="text-slate-200">{formatCost(totalCost)}</strong>
            </span>
          </div>
        ) : null}
      </div>

      {/* Row 3: Validation summary line */}
      <div className="min-h-4 text-[11px]">
        {stream.status === "provider_error" && stream.providerError ? (
          <p className="text-rose-300">
            &gt; [{stream.providerError.category}]{" "}
            {hideMetrics
              ? "Provider error (details hidden until reveal)"
              : stream.providerError.message}
          </p>
        ) : stream.status === "stopped" ? (
          <p className="text-slate-400">&gt; Stream stopped by user</p>
        ) : activeSnapshot?.status === "valid" ? (
          <p className="text-emerald-300/90">
            &gt; All 3 validation stages passed
            {warnings.length > 0 ? ` (${warnings.length} unknown key warning${warnings.length > 1 ? "s" : ""})` : ""}
          </p>
        ) : errors.length > 0 ? (
          <p className="truncate text-amber-300">
            &gt; Attempt {viewedAttempt} failed: {errors[0]!.path}: {errors[0]!.message}
            {errors.length > 1 ? ` (+${errors.length - 1} more)` : ""}
          </p>
        ) : stream.status === "retrying_2" && stream.attempt1?.errors[0] ? (
          <p className="truncate text-amber-300">
            &gt; Attempt 1 failed: {stream.attempt1.errors[0].path}:{" "}
            {stream.attempt1.errors[0].message}
          </p>
        ) : stream.status === "streaming_1" ? (
          <p className="text-slate-400">&gt; Streaming shapes as JSON tokens arrive...</p>
        ) : (
          <p className="text-slate-500">&gt; Enter a prompt and press Duel! to start</p>
        )}
      </div>

      {/* Live Token Stream Panel (auto-scrolling raw JSON) */}
      {showLiveStream && stream.status !== "idle" ? (
        <div className="space-y-1">
          <div className="flex items-center justify-between text-[10px]">
            <span className="inline-flex items-center gap-1.5 font-semibold uppercase tracking-wider text-slate-400">
              {isViewingLiveAttempt ? (
                <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 status-pulse" />
              ) : null}
              Live JSON Stream (Attempt {viewedAttempt})
            </span>
            <span className="font-mono text-slate-500 tabular-nums">
              {rawJsonText.length.toLocaleString()} chars
            </span>
          </div>
          <pre
            ref={streamPreRef}
            onScroll={handleStreamScroll}
            aria-label={`Live JSON stream for attempt ${viewedAttempt}`}
            className="h-28 overflow-y-auto rounded border border-slate-800 bg-slate-950/90 p-2 font-mono text-[11px] leading-relaxed text-cyan-100/90 whitespace-pre-wrap break-all"
          >
            {rawJsonText ? (
              <>
                {rawJsonText}
                {isViewingLiveAttempt ? (
                  <span
                    aria-hidden="true"
                    className="ml-0.5 inline-block h-3 w-1.5 align-middle bg-cyan-400 status-pulse"
                  />
                ) : null}
              </>
            ) : isViewingLiveAttempt ? (
              <span className="text-slate-500 italic">
                Thinking... waiting for first JSON token
              </span>
            ) : (
              <span className="text-slate-500 italic">No tokens received</span>
            )}
          </pre>
        </div>
      ) : null}

      {/* Row 4: Action buttons */}
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <button
          type="button"
          onClick={() => setDrawerOpen((prev) => !prev)}
          disabled={!rawJsonText && errors.length === 0 && displayedShapes.length === 0}
          aria-expanded={drawerOpen}
          className="rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1 font-medium text-slate-200 transition-colors hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          {drawerOpen ? "Hide Inspector" : "Inspect JSON"}
        </button>

        <button
          type="button"
          onClick={handleExportSvg}
          disabled={displayedShapes.length === 0}
          className="rounded-md border border-slate-700 bg-slate-800/80 px-2.5 py-1 font-medium text-slate-200 transition-colors hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Export SVG
        </button>
      </div>

      {/* Expandable JSON & Error Inspector drawer */}
      {drawerOpen ? (
        <div className="space-y-3 border-t border-slate-800 pt-3">
          {errors.length > 0 ? (
            <div className="space-y-1">
              <p className="font-semibold uppercase tracking-wider text-rose-300 text-[10px]">
                Validation Errors (Attempt {viewedAttempt})
              </p>
              <ul className="space-y-1">
                {errors.map((err, i) => (
                  <li
                    key={`${err.path}-${i}`}
                    onMouseEnter={() =>
                      err.shapeIndex !== undefined ? onHoverShape(err.shapeIndex) : undefined
                    }
                    onMouseLeave={() => onHoverShape(null)}
                    className={`rounded border px-2 py-1 font-mono text-[11px] ${
                      err.shapeIndex !== undefined && highlightedIndex === err.shapeIndex
                        ? "border-cyan-400 bg-cyan-950/60 text-cyan-100"
                        : "border-rose-500/30 bg-rose-950/30 text-rose-200"
                    }`}
                  >
                    <span className="font-semibold">[S{err.stage}] {err.path}:</span>{" "}
                    {err.message}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {warnings.length > 0 ? (
            <div className="space-y-1">
              <p className="font-semibold uppercase tracking-wider text-amber-300 text-[10px]">
                Warnings
              </p>
              <ul className="space-y-0.5 text-[11px] text-amber-200/90">
                {warnings.map((w, i) => (
                  <li key={i} className="font-mono">
                    • {w}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {displayedShapes.length > 0 ? (
            <div className="space-y-1">
              <p className="font-semibold uppercase tracking-wider text-slate-400 text-[10px]">
                Shapes (hover to highlight on canvas)
              </p>
              <div className="max-h-36 overflow-y-auto rounded border border-slate-800 bg-slate-950/80 divide-y divide-slate-800/70">
                {displayedShapes.map((entry) => {
                  const isHovered = highlightedIndex === entry.index;
                  const hasErr = errors.some((e) => e.shapeIndex === entry.index);
                  return (
                    <div
                      key={`${entry.index}-${entry.shape.type}`}
                      tabIndex={0}
                      onMouseEnter={() => onHoverShape(entry.index)}
                      onMouseLeave={() => onHoverShape(null)}
                      onFocus={() => onHoverShape(entry.index)}
                      onBlur={() => onHoverShape(null)}
                      className={`flex items-center justify-between gap-2 px-2 py-1 font-mono text-[11px] cursor-pointer transition-colors focus:outline-none ${
                        isHovered
                          ? "bg-cyan-500/20 text-cyan-100"
                          : hasErr
                            ? "bg-rose-500/10 text-rose-200"
                            : "text-slate-300 hover:bg-slate-800/70"
                      }`}
                    >
                      <span className="truncate">
                        <span className="text-slate-500">#{entry.index}</span>{" "}
                        <span className="font-semibold">{entry.shape.type}</span>
                        {entry.shape.label ? ` · ${entry.shape.label}` : ""}
                      </span>
                      <span className="flex shrink-0 items-center gap-1">
                        {entry.shape.fill && entry.shape.fill !== "none" ? (
                          <span
                            className="inline-block h-2.5 w-2.5 rounded-full border border-slate-600"
                            style={{ backgroundColor: entry.shape.fill }}
                            title={`fill ${entry.shape.fill}`}
                          />
                        ) : null}
                        {entry.shape.stroke && entry.shape.stroke !== "none" ? (
                          <span
                            className="inline-block h-2.5 w-2.5 rounded-full border-2"
                            style={{ borderColor: entry.shape.stroke }}
                            title={`stroke ${entry.shape.stroke}`}
                          />
                        ) : null}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}

          {rawJsonText ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between">
                <p className="font-semibold uppercase tracking-wider text-slate-400 text-[10px]">
                  Raw Output
                </p>
                <button
                  type="button"
                  onClick={() => void handleCopyJson()}
                  className="text-[11px] font-medium text-cyan-400 hover:text-cyan-300"
                >
                  {copied ? "Copied!" : "Copy JSON"}
                </button>
              </div>
              <pre className="max-h-48 overflow-auto rounded border border-slate-800 bg-slate-950 p-2 font-mono text-[11px] text-slate-300 whitespace-pre-wrap break-all">
                {rawJsonText}
              </pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
