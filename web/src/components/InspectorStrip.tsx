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
  CORNER_BORDER,
  CORNER_TEXT,
  isStreamActive,
  type Corner,
} from "./duel-status";

export interface InspectorStripProps {
  corner: Corner;
  stream: ModelStreamState;
  viewedAttempt: 1 | 2;
  onSelectAttempt: (attempt: 1 | 2) => void;
  /** The card's canvas; rendered in a stage that, on fit screens, sizes to the space left. */
  canvas: ReactNode;
  displayedShapes: readonly PreviewShapeEntry[];
  displayedBackground: string | null;
  displayedTitle?: string;
  scrubCount: number;
  onScrubChange: (count: number) => void;
  highlightedIndex: number | null;
  onHoverShape: (index: number | null) => void;
  /** Blind Mode before reveal: hides raw provider error text. */
  hideMetrics: boolean;
  /** Opens the live JSON console sheet instead of the one-line ticker. */
  showLiveStream?: boolean;
  /** The inspector opens as a drawer on the side away from this card. */
  inspectOpen: boolean;
  onInspectOpenChange: (open: boolean) => void;
  exportBaseName: string;
}

const LABEL_CLS = "font-mono text-xs uppercase tracking-[0.08em] text-muted";
const BUTTON_CLS =
  "min-h-11 cursor-pointer border border-line-strong bg-transparent px-3.5 font-semibold text-paper hover:border-paper disabled:cursor-not-allowed disabled:opacity-40";
const LINK_BUTTON_CLS =
  "min-h-11 cursor-pointer px-1 text-sm text-muted underline hover:text-paper";
const TICKER_TAIL_CHARS = 240;

function attemptTitle(n: 1 | 2, status: ModelStreamState["status"]): string {
  if (n === 1) return "Attempt 1 failed validation";
  switch (status) {
    case "retrying_2":
      return "Attempt 2 is streaming";
    case "pass_attempt_2":
      return "Attempt 2 passed validation";
    case "stopped":
      return "Attempt 2 was stopped";
    case "provider_error":
      return "Attempt 2 hit a provider error";
    default:
      return "Attempt 2 failed validation";
  }
}

export function InspectorStrip({
  corner,
  stream,
  viewedAttempt,
  onSelectAttempt,
  canvas,
  displayedShapes,
  displayedBackground,
  displayedTitle,
  scrubCount,
  onScrubChange,
  highlightedIndex,
  onHoverShape,
  hideMetrics,
  showLiveStream = false,
  inspectOpen,
  onInspectOpenChange,
  exportBaseName,
}: InspectorStripProps) {
  const [consoleOpen, setConsoleOpen] = useState(showLiveStream);
  const [copied, setCopied] = useState(false);
  const scrubberId = useId();
  const drawerTitleId = useId();
  const streamPreRef = useRef<HTMLPreElement | null>(null);
  const pinnedToBottomRef = useRef(true);
  const inspectButtonRef = useRef<HTMLButtonElement | null>(null);
  const drawerCloseRef = useRef<HTMLButtonElement | null>(null);
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const onInspectOpenChangeRef = useRef(onInspectOpenChange);
  onInspectOpenChangeRef.current = onInspectOpenChange;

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

  // Drawer: focus its close button on open, close on Escape, return focus on close
  useEffect(() => {
    if (!inspectOpen) return;
    drawerCloseRef.current?.focus();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onInspectOpenChangeRef.current(false);
    };
    document.addEventListener("keydown", onKeyDown);
    const trigger = inspectButtonRef.current;
    const drawer = drawerRef.current;
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      // The drawer is already unmounted here, so focus inside it has dropped to <body>
      const active = document.activeElement;
      if (!active || active === document.body || drawer?.contains(active)) {
        // The trigger can be disabled by now (e.g. auto-advanced to an empty retry)
        const fallback = trigger?.closest("article")?.querySelector<HTMLElement>(
          "button:not(:disabled)",
        );
        (trigger && !trigger.disabled ? trigger : fallback)?.focus();
      }
    };
  }, [inspectOpen]);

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

  // One-line message laid over the bottom of the canvas (errors, stops)
  let messageText: string | null = null;
  let messageIsError = true;
  if (stream.status === "provider_error" && stream.providerError) {
    messageText = `[${stream.providerError.category}] ${
      hideMetrics
        ? "Provider error (details hidden until reveal)"
        : stream.providerError.message
    }`;
  } else if (stream.status === "stopped") {
    messageText = "Stream stopped by user";
    messageIsError = false;
  } else if (activeSnapshot?.status !== "valid" && errors.length > 0) {
    messageText = `Attempt ${viewedAttempt} failed: ${errors[0]!.path}: ${errors[0]!.message}${
      errors.length > 1 ? ` (+${errors.length - 1} more)` : ""
    }`;
  } else if (stream.status === "retrying_2" && stream.attempt1?.errors[0]) {
    messageText = `Attempt 1 failed: ${stream.attempt1.errors[0].path}: ${stream.attempt1.errors[0].message}`;
  }

  const tickerText = rawJsonText.replace(/\s+/g, " ");

  return (
    <>
      {/* Canvas stage: fills the card's spare height on fit screens */}
      <div className="flex px-5 pt-4 fit:min-h-0 fit:flex-1 fit:flex-col">
        <div className="flex w-full justify-center fit:min-h-0 fit:flex-1 fit:[container-type:size]">
          <div className="relative w-full max-w-[560px] fit:w-[min(100cqw,100cqh)] fit:max-w-none">
            {canvas}

              {hasRetry ? (
                <div
                  role="group"
                  aria-label="Compare validation attempts"
                  className="absolute top-px right-px flex items-center border-b border-l border-line bg-ink/90 pl-2.5"
                >
                  <span aria-hidden="true" className={`mr-2 ${LABEL_CLS}`}>
                    Attempt
                  </span>
                  {([1, 2] as const).map((n) => {
                    const active = viewedAttempt === n;
                    return (
                      <button
                        key={n}
                        type="button"
                        onClick={() => onSelectAttempt(n)}
                        aria-pressed={active}
                        title={attemptTitle(n, stream.status)}
                        aria-label={`Attempt ${n}`}
                        className={`min-h-11 min-w-11 cursor-pointer border px-3 text-sm ${
                          active
                            ? "border-paper bg-paper font-bold text-ink"
                            : "border-transparent bg-transparent font-semibold text-paper hover:border-paper"
                        }`}
                      >
                        {n}
                      </button>
                    );
                  })}
                </div>
              ) : null}

            <div className="pointer-events-none absolute inset-px flex flex-col justify-end">
              {messageText ? (
                <p
                  className={`pointer-events-auto m-0 truncate border-t bg-ink/90 px-3 py-2 font-mono text-xs ${
                    messageIsError ? "border-coral text-coral" : "border-line text-muted"
                  }`}
                  title={messageText}
                >
                  {messageText}
                </p>
              ) : null}

              {stream.status === "idle" ? null : consoleOpen ? (
                <div className="pointer-events-auto flex h-[45%] min-h-32 flex-col border-t border-line bg-ink/95">
                  <div className="flex items-center justify-between gap-2 px-3">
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
                        className={LINK_BUTTON_CLS}
                      >
                        Collapse
                      </button>
                    </span>
                  </div>
                  <pre
                    ref={streamPreRef}
                    onScroll={handleStreamScroll}
                    aria-label={`Live JSON stream for attempt ${viewedAttempt}`}
                    className="m-0 min-h-0 flex-1 overflow-y-auto px-3 pb-2 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap text-paper"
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
              ) : isStreaming ? (
                <button
                  type="button"
                  onClick={() => setConsoleOpen(true)}
                  aria-expanded={false}
                  aria-label={`Expand live JSON console for attempt ${viewedAttempt}`}
                  title="Expand live JSON console"
                  className="pointer-events-auto flex min-h-10 w-full cursor-pointer justify-end overflow-hidden border-t border-line bg-ink/90 px-3 py-2 font-mono text-xs text-paper hover:bg-ink"
                >
                  <span className="shrink-0 whitespace-nowrap">
                    {tickerText
                      ? tickerText.length > TICKER_TAIL_CHARS
                        ? `…${tickerText.slice(-TICKER_TAIL_CHARS)}`
                        : tickerText
                      : "Thinking... waiting for first JSON token"}
                  </span>
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* Compact control row */}
      <div className="flex flex-wrap items-center gap-2 px-5 pt-3 pb-4">
        {showLayers ? (
          <div className="flex min-w-36 flex-1 items-center gap-2.5">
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
          <p className="m-0 flex min-h-11 flex-1 items-center gap-2.5">
            <span
              className={`font-display text-[32px] leading-none tabular-nums ${CORNER_TEXT[corner]}`}
            >
              {displayedShapes.length}
            </span>
            <span className={`whitespace-nowrap ${LABEL_CLS}`}>
              {isStreaming
                ? "shapes so far"
                : displayedShapes.length === 1
                  ? "shape"
                  : "shapes"}
            </span>
          </p>
        )}

        <div className="ml-auto flex flex-wrap items-center gap-2">
          <button
            ref={inspectButtonRef}
            type="button"
            onClick={() => onInspectOpenChange(!inspectOpen)}
            disabled={!rawJsonText && errors.length === 0 && displayedShapes.length === 0}
            aria-expanded={inspectOpen}
            aria-label="Inspect JSON"
            className={BUTTON_CLS}
          >
            JSON
          </button>
          <button
            type="button"
            onClick={handleExportSvg}
            disabled={displayedShapes.length === 0}
            aria-label="Export SVG"
            className={BUTTON_CLS}
          >
            SVG
          </button>
        </div>
      </div>

      {/* Inspector drawer: opens on the far side so this card's canvas stays visible */}
      {inspectOpen ? (
        <div
          ref={drawerRef}
          role="dialog"
          aria-modal="false"
          aria-labelledby={drawerTitleId}
          className={`fixed top-0 bottom-0 z-40 flex w-[min(440px,92vw)] flex-col border-t-4 bg-panel text-xs shadow-2xl shadow-black/60 ${
            CORNER_BORDER[corner]
          } ${corner === "a" ? "right-0 border-l border-l-line" : "left-0 border-r border-r-line"}`}
        >
          <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2">
            <h2
              id={drawerTitleId}
              className="m-0 font-display text-xl font-normal tracking-[0.04em] uppercase"
            >
              <span className={CORNER_TEXT[corner]}>Model {corner.toUpperCase()}</span>{" "}
              · attempt {viewedAttempt}
            </h2>
            <button
              ref={drawerCloseRef}
              type="button"
              onClick={() => onInspectOpenChange(false)}
              className={BUTTON_CLS}
            >
              Close
            </button>
          </div>

          <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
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
                <div className="max-h-64 divide-y divide-line overflow-y-auto border border-line bg-ink">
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
                <pre className="m-0 max-h-80 overflow-auto border border-line bg-ink p-2 font-mono break-all whitespace-pre-wrap text-paper">
                  {rawJsonText}
                </pre>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
