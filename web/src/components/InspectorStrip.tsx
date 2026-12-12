import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type {
  AttemptSnapshot,
  ModelStreamState,
  PreviewShapeEntry,
} from "../hooks/useDrawStream";
import { buildExportSvgString, downloadSvgFile } from "../utils/svg-export";
import {
  CORNER_ACCENT,
  CORNER_BG,
  CORNER_TEXT,
  isStreamActive,
  type Corner,
} from "./duel-status";

export interface InspectorStripProps {
  corner: Corner;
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
  /** Blind Mode before reveal: hides metrics note and raw provider error text. */
  hideMetrics: boolean;
  /** Opens the full auto-scrolling JSON console instead of the one-line ticker. */
  showLiveStream?: boolean;
  exportBaseName: string;
}

const LABEL_CLS = "font-mono text-xs uppercase tracking-[0.08em] text-muted";
const BUTTON_CLS =
  "min-h-11 cursor-pointer border border-line-strong bg-transparent px-4 font-semibold text-paper hover:border-paper disabled:cursor-not-allowed disabled:opacity-40";
const TICKER_TAIL_CHARS = 240;

function attempt2Label(status: ModelStreamState["status"]): string {
  switch (status) {
    case "retrying_2":
      return "Attempt 2 · live";
    case "pass_attempt_2":
      return "Attempt 2 · healed";
    case "stopped":
      return "Attempt 2 · stopped";
    case "provider_error":
      return "Attempt 2 · error";
    default:
      return "Attempt 2 · failed";
  }
}

export function InspectorStrip({
  corner,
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
  const [consoleOpen, setConsoleOpen] = useState(showLiveStream);
  const [copied, setCopied] = useState(false);
  const scrubberId = useId();
  const streamPreRef = useRef<HTMLPreElement | null>(null);
  const pinnedToBottomRef = useRef(true);

  // The global toggle opens/closes every console; each card can still override it
  useEffect(() => {
    setConsoleOpen(showLiveStream);
  }, [showLiveStream]);

  const isStreaming = isStreamActive(stream.status);
  const hasRetry =
    stream.attempt1 !== null &&
    (stream.attempt2 !== null || stream.currentAttempt === 2);

  const activeSnapshot: AttemptSnapshot | null =
    viewedAttempt === 1 ? stream.attempt1 : stream.attempt2;

  const rawJsonText =
    activeSnapshot?.rawOutput ??
    (viewedAttempt === stream.currentAttempt ? stream.liveRawOutput : "");

  const isViewingLiveAttempt =
    isStreaming && viewedAttempt === stream.currentAttempt;

  useEffect(() => {
    pinnedToBottomRef.current = true;
  }, [viewedAttempt, consoleOpen]);

  useEffect(() => {
    if (!consoleOpen || !pinnedToBottomRef.current) return;
    const el = streamPreRef.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
    }
  }, [rawJsonText, consoleOpen, viewedAttempt]);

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

  const showLayers = !isStreaming && displayedShapes.length > 1;
  const metricsNote =
    hideMetrics && stream.status !== "idle" ? (
      <span className="font-mono text-xs text-muted">metrics hidden until reveal</span>
    ) : null;

  const attemptToggle = hasRetry ? (
    <div role="group" aria-label="Compare validation attempts" className="flex">
      {([1, 2] as const).map((n) => {
        const active = viewedAttempt === n;
        return (
          <button
            key={n}
            type="button"
            onClick={() => onSelectAttempt(n)}
            aria-pressed={active}
            className={`min-h-11 cursor-pointer border px-3 text-sm ${
              active
                ? "border-paper bg-paper font-bold text-ink"
                : "border-line-strong bg-transparent font-semibold text-paper hover:border-paper"
            }`}
          >
            {n === 1 ? "Attempt 1 · failed" : attempt2Label(stream.status)}
          </button>
        );
      })}
    </div>
  ) : null;

  let statusLine: ReactNode = null;
  if (stream.status === "provider_error" && stream.providerError) {
    statusLine = (
      <p className="m-0 truncate border border-coral bg-ink px-3 py-2.5 font-mono text-xs text-coral">
        [{stream.providerError.category}]{" "}
        {hideMetrics
          ? "Provider error (details hidden until reveal)"
          : stream.providerError.message}
      </p>
    );
  } else if (stream.status === "stopped") {
    statusLine = (
      <p className="m-0 font-mono text-[13px] text-muted">Stream stopped by user</p>
    );
  } else if (activeSnapshot?.status === "valid") {
    statusLine = (
      <p className="m-0 flex items-center gap-2 font-mono text-[13px] text-ok">
        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full bg-ok" />
        {viewedAttempt === 2 ? "Recovered on attempt 2" : "Attempt 1 valid"} · all 3
        validation stages passed
        {warnings.length > 0
          ? ` (${warnings.length} unknown key warning${warnings.length > 1 ? "s" : ""})`
          : ""}
      </p>
    );
  } else if (errors.length > 0) {
    statusLine = (
      <p className="m-0 truncate border border-coral bg-ink px-3 py-2.5 font-mono text-xs text-coral">
        Attempt {viewedAttempt} failed: {errors[0]!.path}: {errors[0]!.message}
        {errors.length > 1 ? ` (+${errors.length - 1} more)` : ""}
      </p>
    );
  } else if (stream.status === "retrying_2" && stream.attempt1?.errors[0]) {
    statusLine = (
      <p className="m-0 truncate border border-coral bg-ink px-3 py-2.5 font-mono text-xs text-coral">
        Attempt 1 failed: {stream.attempt1.errors[0].path}:{" "}
        {stream.attempt1.errors[0].message}
      </p>
    );
  } else if (stream.status === "idle") {
    statusLine = (
      <p className="m-0 font-mono text-[13px] text-muted">
        Enter a prompt and press Duel! to start
      </p>
    );
  }

  const tickerText = rawJsonText.replace(/\s+/g, " ");

  return (
    <>
      {showLayers ? (
        <div className="flex items-center gap-3">
          <label htmlFor={scrubberId} className={LABEL_CLS}>
            Layers
          </label>
          <input
            id={scrubberId}
            type="range"
            min={1}
            max={displayedShapes.length}
            value={Math.min(scrubCount, displayedShapes.length)}
            onChange={(e) => onScrubChange(Number(e.target.value))}
            className={`h-11 min-w-0 flex-grow cursor-pointer ${CORNER_ACCENT[corner]}`}
          />
          <span className="font-mono text-[13px] tabular-nums">
            {Math.min(scrubCount, displayedShapes.length)}/{displayedShapes.length}
          </span>
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="m-0 flex items-baseline gap-2.5">
            <span
              className={`font-display text-[40px] leading-none tabular-nums ${CORNER_TEXT[corner]}`}
            >
              {displayedShapes.length}
            </span>
            <span className={LABEL_CLS}>
              {isStreaming
                ? "shapes so far"
                : displayedShapes.length === 1
                  ? "shape"
                  : "shapes"}
            </span>
          </p>
          {attemptToggle ?? metricsNote}
        </div>
      )}

      {statusLine}

      {stream.status !== "idle" ? (
        consoleOpen ? (
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className={`inline-flex items-center gap-2 ${LABEL_CLS}`}>
                {isViewingLiveAttempt ? (
                  <span
                    aria-hidden="true"
                    className={`status-pulse h-2 w-2 rounded-full ${CORNER_BG[corner]}`}
                  />
                ) : null}
                Live JSON · attempt {viewedAttempt}
              </span>
              <span className="flex items-center gap-3">
                <span className="font-mono text-xs text-muted tabular-nums">
                  {rawJsonText.length.toLocaleString()} chars
                </span>
                <button
                  type="button"
                  onClick={() => setConsoleOpen(false)}
                  aria-expanded={true}
                  className="min-h-11 cursor-pointer px-1 text-sm text-muted underline hover:text-paper"
                >
                  Collapse
                </button>
              </span>
            </div>
            <pre
              ref={streamPreRef}
              onScroll={handleStreamScroll}
              aria-label={`Live JSON stream for attempt ${viewedAttempt}`}
              className="m-0 h-32 overflow-y-auto border border-line bg-ink p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-paper"
            >
              {rawJsonText ? (
                <>
                  {rawJsonText}
                  {isViewingLiveAttempt ? (
                    <span
                      aria-hidden="true"
                      className={`status-pulse ml-0.5 inline-block h-3 w-1.5 align-middle ${CORNER_BG[corner]}`}
                    />
                  ) : null}
                </>
              ) : isViewingLiveAttempt ? (
                <span className="text-muted italic">
                  Thinking... waiting for first JSON token
                </span>
              ) : (
                <span className="text-muted italic">No tokens received</span>
              )}
            </pre>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConsoleOpen(true)}
            aria-expanded={false}
            aria-label={`Expand live JSON console for attempt ${viewedAttempt}`}
            title="Expand live JSON console"
            className="flex min-h-11 w-full cursor-pointer justify-end overflow-hidden border border-line bg-ink px-3 py-2.5 text-left font-mono text-xs text-paper hover:border-line-strong"
          >
            <span className="shrink-0 whitespace-nowrap">
              {tickerText
                ? tickerText.length > TICKER_TAIL_CHARS
                  ? `…${tickerText.slice(-TICKER_TAIL_CHARS)}`
                  : tickerText
                : isViewingLiveAttempt
                  ? "Thinking... waiting for first JSON token"
                  : "No tokens received"}
            </span>
          </button>
        )
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex gap-2.5">
          <button
            type="button"
            onClick={() => setDrawerOpen((prev) => !prev)}
            disabled={!rawJsonText && errors.length === 0 && displayedShapes.length === 0}
            aria-expanded={drawerOpen}
            className={BUTTON_CLS}
          >
            {drawerOpen ? "Hide inspector" : "Inspect JSON"}
          </button>
          <button
            type="button"
            onClick={handleExportSvg}
            disabled={displayedShapes.length === 0}
            className={BUTTON_CLS}
          >
            Export SVG
          </button>
        </div>
        {showLayers ? (attemptToggle ?? metricsNote) : null}
      </div>

      {drawerOpen ? (
        <div className="flex flex-col gap-3 border-t border-line pt-3 text-xs">
          {errors.length > 0 ? (
            <div className="flex flex-col gap-1">
              <p className={`m-0 ${LABEL_CLS} text-coral`}>
                Validation errors (attempt {viewedAttempt})
              </p>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {errors.map((err, i) => (
                  <li
                    key={`${err.path}-${i}`}
                    onMouseEnter={() =>
                      err.shapeIndex !== undefined ? onHoverShape(err.shapeIndex) : undefined
                    }
                    onMouseLeave={() => onHoverShape(null)}
                    className={`border px-2 py-1 font-mono ${
                      err.shapeIndex !== undefined && highlightedIndex === err.shapeIndex
                        ? "border-paper bg-line text-paper"
                        : "border-coral/50 bg-ink text-coral"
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
            <div className="flex flex-col gap-1">
              <p className={`m-0 ${LABEL_CLS} text-corner-a`}>Warnings</p>
              <ul className="m-0 flex list-none flex-col gap-0.5 p-0 font-mono text-corner-a">
                {warnings.map((w, i) => (
                  <li key={i}>• {w}</li>
                ))}
              </ul>
            </div>
          ) : null}

          {displayedShapes.length > 0 ? (
            <div className="flex flex-col gap-1">
              <p className={`m-0 ${LABEL_CLS}`}>Shapes (hover to highlight on canvas)</p>
              <div className="max-h-40 divide-y divide-line overflow-y-auto border border-line bg-ink">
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
                      className={`flex cursor-pointer items-center justify-between gap-2 px-2 py-1 font-mono focus:outline-none ${
                        isHovered
                          ? "bg-line text-paper"
                          : hasErr
                            ? "bg-coral/10 text-coral"
                            : "text-paper hover:bg-panel"
                      }`}
                    >
                      <span className="truncate">
                        <span className="text-muted">#{entry.index}</span>{" "}
                        <span className="font-semibold">{entry.shape.type}</span>
                        {entry.shape.label ? ` · ${entry.shape.label}` : ""}
                      </span>
                      <span className="flex shrink-0 items-center gap-1">
                        {entry.shape.fill && entry.shape.fill !== "none" ? (
                          <span
                            className="inline-block h-2.5 w-2.5 rounded-full border border-line-strong"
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
            <div className="flex flex-col gap-1">
              <div className="flex items-center justify-between">
                <p className={`m-0 ${LABEL_CLS}`}>Raw output</p>
                <button
                  type="button"
                  onClick={() => void handleCopyJson()}
                  className="min-h-11 cursor-pointer px-1 font-semibold text-paper underline hover:text-white"
                >
                  {copied ? "Copied!" : "Copy JSON"}
                </button>
              </div>
              <pre className="m-0 max-h-48 overflow-auto border border-line bg-ink p-2 font-mono break-all whitespace-pre-wrap text-paper">
                {rawJsonText}
              </pre>
            </div>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
