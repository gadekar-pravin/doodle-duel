import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  pickRandomDistinctPair,
  type ModelId,
  type PublicModelInfo,
} from "../../../shared/models";
import {
  PALETTES,
  PRESET_PROMPTS,
  resolveConstraintsForMode,
  type GameMode,
} from "../../../shared/tasks";
import {
  useDrawStream,
  type ModelStreamState,
  type PreviewShapeEntry,
} from "../hooks/useDrawStream";
import type { BlindVoteRecord, VoteChoice } from "../hooks/useVoteRecord";
import {
  CORNER_BG,
  CORNER_OUTLINE,
  computeTapeStats,
  describeStatus,
  formatCost,
  isStreamActive,
  isStreamDone,
  type Corner,
  type TapeStats,
} from "./duel-status";
import { InspectorStrip } from "./InspectorStrip";
import { SvgCanvas } from "./SvgCanvas";

type MatchupMode = "random" | "manual";

interface SlotViewState {
  viewedAttempt: 1 | 2;
  scrubCount: number | null;
  hoveredIndex: number | null;
}

const DEFAULT_SLOT_VIEW: SlotViewState = {
  viewedAttempt: 1,
  scrubCount: null,
  hoveredIndex: null,
};

const MODES = [
  { id: "free_draw", label: "Free Draw" },
  { id: "ten_shapes", label: "10 Shapes" },
  { id: "palette_lock", label: "Palette Lock" },
] as const;

const LABEL_CLS =
  "font-mono text-xs uppercase tracking-[0.08em] text-muted";

function segmentCls(active: boolean): string {
  return `min-h-11 cursor-pointer border px-3.5 ${
    active
      ? "border-paper bg-paper font-bold text-ink"
      : "border-line-strong bg-transparent font-semibold text-paper hover:border-paper"
  }`;
}

const SELECT_CLS =
  "min-h-11 border border-line-strong bg-panel px-3 text-paper focus:border-paper focus:outline-none disabled:opacity-40";

function VsMark({ size }: { size: "lg" | "md" }) {
  return (
    <div
      aria-hidden="true"
      className={`flex -skew-x-[8deg] justify-center font-display leading-[0.9] ${
        size === "lg" ? "text-[120px] fit:text-[88px]" : "text-[96px] fit:text-[64px]"
      }`}
    >
      <span className="text-corner-a">V</span>
      <span className="text-corner-b">S</span>
    </div>
  );
}

const TAPE_ROWS: { label: string; format: (s: TapeStats) => string }[] = [
  { label: "TTFS", format: (s) => (s.ttfsMs !== null ? `${s.ttfsMs} ms` : "—") },
  { label: "Total", format: (s) => (s.totalMs !== null ? `${s.totalMs} ms` : "—") },
  { label: "Attempts", format: (s) => (s.attempts !== null ? `${s.attempts}` : "—") },
  { label: "Shapes", format: (s) => (s.shapes !== null ? `${s.shapes}` : "—") },
  { label: "Tokens in", format: (s) => (s.tokensIn !== null ? `${s.tokensIn}` : "—") },
  { label: "Tokens out", format: (s) => (s.tokensOut !== null ? `${s.tokensOut}` : "—") },
  { label: "tok/s", format: (s) => (s.tokensPerSec !== null ? `${s.tokensPerSec}` : "—") },
  { label: "Cost", format: (s) => formatCost(s.costUsd) },
];

function TaleOfTheTape({ stats }: { stats: [TapeStats, TapeStats] }) {
  return (
    <div className="w-full max-w-md">
      <h2 className="mb-2.5 text-center font-display text-2xl font-normal uppercase tracking-[0.05em] fit:mb-1.5 fit:text-xl">
        Tale of the tape
      </h2>
      <dl className="border-b border-line-strong">
        {TAPE_ROWS.map((row) => (
          <div
            key={row.label}
            className="grid grid-cols-[1fr_auto_1fr] items-center gap-2.5 border-t border-line-strong py-3 fit:py-2"
          >
            <dd className="m-0 font-mono text-[15px] font-semibold text-corner-a tabular-nums">
              {row.format(stats[0])}
            </dd>
            <dt className={LABEL_CLS}>{row.label}</dt>
            <dd className="m-0 text-right font-mono text-[15px] font-semibold text-corner-b tabular-nums">
              {row.format(stats[1])}
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

interface ArenaProps {
  models: readonly PublicModelInfo[];
  onRecordVote: (record: BlindVoteRecord) => void;
}

export function Arena({ models, onRecordVote }: ArenaProps) {
  const enabledModels = useMemo(
    () => models.filter((m) => m.configured),
    [models],
  );
  const canDuel = enabledModels.length >= 2;

  const [mode, setMode] = useState<GameMode>("free_draw");
  const [paletteId, setPaletteId] = useState<string>(PALETTES[0]!.id);
  const [blindMode, setBlindMode] = useState<boolean>(true);
  const [showLiveStream, setShowLiveStream] = useState<boolean>(false);
  const [matchupMode, setMatchupMode] = useState<MatchupMode>("random");
  const [manualModelA, setManualModelA] = useState<ModelId>(
    models[0]?.id ?? "gemini-3.8-flash",
  );
  const [manualModelB, setManualModelB] = useState<ModelId>(
    models[2]?.id ?? "claude-haiku",
  );
  const [prompt, setPrompt] = useState<string>(PRESET_PROMPTS[0]!.prompt);

  const [duelId, setDuelId] = useState<string | null>(null);
  const [activePrompt, setActivePrompt] = useState<string>("");
  const [activeMode, setActiveMode] = useState<GameMode>("free_draw");
  const [activePaletteId, setActivePaletteId] = useState<string>(PALETTES[0]!.id);
  const [activePair, setActivePair] = useState<[PublicModelInfo, PublicModelInfo]>(
    () => [models[0]!, models[2] ?? models[1] ?? models[0]!],
  );
  const [revealed, setRevealed] = useState<boolean>(false);
  const [currentDuelVote, setCurrentDuelVote] = useState<VoteChoice | null>(null);
  // Setup collapses to a one-line bar once a duel starts, freeing height for the canvases
  const [setupOpen, setSetupOpen] = useState<boolean>(true);
  // At most one inspector drawer open at a time; it opens on the side away from its card
  const [inspectSlot, setInspectSlot] = useState<0 | 1 | null>(null);

  const [slotViews, setSlotViews] = useState<[SlotViewState, SlotViewState]>([
    DEFAULT_SLOT_VIEW,
    DEFAULT_SLOT_VIEW,
  ]);

  const slotAStream = useDrawStream();
  const slotBStream = useDrawStream();
  const slotStreams: [ModelStreamState, ModelStreamState] = [
    slotAStream.state,
    slotBStream.state,
  ];

  // Keep manual selections pointed at enabled distinct models once health loads
  useEffect(() => {
    if (enabledModels.length < 2) return;
    const enabledIds = new Set(enabledModels.map((m) => m.id));
    if (!enabledIds.has(manualModelA) || !enabledIds.has(manualModelB) || manualModelA === manualModelB) {
      setManualModelA(enabledModels[0]!.id);
      setManualModelB(enabledModels[1]!.id);
    }
  }, [enabledModels, manualModelA, manualModelB]);

  // Keep idle pair labels in sync with loaded models before first duel
  useEffect(() => {
    if (duelId !== null || enabledModels.length < 2) return;
    const first =
      enabledModels.find((m) => m.id === manualModelA) ?? enabledModels[0]!;
    const second =
      enabledModels.find((m) => m.id === manualModelB && m.id !== first.id) ??
      enabledModels.find((m) => m.id !== first.id)!;
    setActivePair([first, second]);
  }, [duelId, enabledModels, manualModelA, manualModelB]);

  // Auto-advance viewedAttempt to 2 when either slot enters Attempt 2
  useEffect(() => {
    if (slotAStream.state.currentAttempt === 2 || slotAStream.state.attempt2) {
      setSlotViews((prev) =>
        prev[0].viewedAttempt === 2
          ? prev
          : [{ ...prev[0], viewedAttempt: 2, scrubCount: null }, prev[1]],
      );
    }
  }, [slotAStream.state.currentAttempt, slotAStream.state.attempt2]);

  useEffect(() => {
    if (slotBStream.state.currentAttempt === 2 || slotBStream.state.attempt2) {
      setSlotViews((prev) =>
        prev[1].viewedAttempt === 2
          ? prev
          : [prev[0], { ...prev[1], viewedAttempt: 2, scrubCount: null }],
      );
    }
  }, [slotBStream.state.currentAttempt, slotBStream.state.attempt2]);

  // Rules shown in the center column follow the running duel, else the current selection
  const rulesConstraints = useMemo(
    () =>
      duelId !== null
        ? resolveConstraintsForMode(activeMode, activePaletteId)
        : resolveConstraintsForMode(mode, paletteId),
    [duelId, activeMode, activePaletteId, mode, paletteId],
  );

  const anyStreaming =
    isStreamActive(slotAStream.state.status) ||
    isStreamActive(slotBStream.state.status);
  const bothDone =
    duelId !== null &&
    isStreamDone(slotAStream.state.status) &&
    isStreamDone(slotBStream.state.status);

  const hideIdentities = blindMode && !revealed && duelId !== null;
  const awaitingVote = hideIdentities && bothDone && currentDuelVote === null;

  const startDuel = (targetPrompt: string) => {
    const trimmed = targetPrompt.trim();
    if (!trimmed || enabledModels.length < 2) return;

    let pair: [PublicModelInfo, PublicModelInfo];
    if (matchupMode === "random") {
      pair = pickRandomDistinctPair(enabledModels);
    } else {
      const mA =
        enabledModels.find((m) => m.id === manualModelA) ?? enabledModels[0]!;
      const mB =
        enabledModels.find((m) => m.id === manualModelB && m.id !== mA.id) ??
        enabledModels.find((m) => m.id !== mA.id)!;
      pair = blindMode && Math.random() < 0.5 ? [mB, mA] : [mA, mB];
    }

    const nextDuelId = `duel-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    setDuelId(nextDuelId);
    setActivePrompt(trimmed);
    setActiveMode(mode);
    setActivePaletteId(paletteId);
    setActivePair(pair);
    setRevealed(!blindMode);
    setCurrentDuelVote(null);
    setSlotViews([DEFAULT_SLOT_VIEW, DEFAULT_SLOT_VIEW]);
    setSetupOpen(false);
    setInspectSlot(null);

    slotAStream.start({
      duelId: nextDuelId,
      modelId: pair[0].id,
      prompt: trimmed,
      mode,
      paletteId,
    });
    slotBStream.start({
      duelId: nextDuelId,
      modelId: pair[1].id,
      prompt: trimmed,
      mode,
      paletteId,
    });
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    startDuel(prompt);
  };

  const handleCancel = () => {
    slotAStream.cancel();
    slotBStream.cancel();
  };

  // Back to the start screen: stop both streams and clear the finished duel
  const handleNewDuel = () => {
    slotAStream.reset();
    slotBStream.reset();
    setDuelId(null);
    setActivePrompt("");
    setRevealed(false);
    setCurrentDuelVote(null);
    setSlotViews([DEFAULT_SLOT_VIEW, DEFAULT_SLOT_VIEW]);
    setInspectSlot(null);
    setSetupOpen(true);
  };

  const handleVote = (winner: VoteChoice) => {
    if (!duelId || currentDuelVote !== null) return;
    onRecordVote({
      duelId,
      prompt: activePrompt,
      mode: activeMode,
      winner,
      participants: [activePair[0].id, activePair[1].id],
      votedAt: new Date().toISOString(),
    });
    setCurrentDuelVote(winner);
    setRevealed(true);
  };

  const handleSelectManualA = (nextId: ModelId) => {
    if (nextId === manualModelB) {
      setManualModelB(manualModelA);
    }
    setManualModelA(nextId);
  };

  const handleSelectManualB = (nextId: ModelId) => {
    if (nextId === manualModelA) {
      setManualModelA(manualModelB);
    }
    setManualModelB(nextId);
  };

  const updateSlotView = (slotIdx: 0 | 1, patch: Partial<SlotViewState>) => {
    setSlotViews((prev) =>
      slotIdx === 0
        ? [{ ...prev[0], ...patch }, prev[1]]
        : [prev[0], { ...prev[1], ...patch }],
    );
  };

  const slotLetter = (idx: 0 | 1) => (idx === 0 ? "A" : "B");

  let kicker: string;
  if (duelId === null) {
    kicker = "Next bout · pick a prompt and press Duel!";
  } else if (anyStreaming) {
    kicker = "Live · now drawing";
  } else if (awaitingVote) {
    kicker = "Both drawings are in · cast your vote";
  } else if (currentDuelVote === "tie") {
    kicker = "Decision · you called it a tie";
  } else if (currentDuelVote !== null) {
    const winnerIdx = activePair[0].id === currentDuelVote ? 0 : 1;
    kicker = `Decision · you voted Model ${slotLetter(winnerIdx)}`;
  } else if (bothDone) {
    kicker = blindMode ? "Revealed · no vote cast" : "Final · both drawings are in";
  } else {
    kicker = "Bout stopped";
  }

  const showTape = duelId !== null && !hideIdentities;
  const tapeStats: [TapeStats, TapeStats] = [
    computeTapeStats(slotAStream.state, activePair[0].id),
    computeTapeStats(slotBStream.state, activePair[1].id),
  ];
  const centerColumn = (
    <CenterColumn
      key="center"
      awaitingVote={awaitingVote}
      showTape={showTape}
      tapeStats={tapeStats}
      rulesConstraints={rulesConstraints}
      voteIds={[activePair[0].id, activePair[1].id]}
      hideIdentities={hideIdentities}
      onVote={handleVote}
      onReveal={() => setRevealed(true)}
      onNewDuel={anyStreaming ? null : handleNewDuel}
    />
  );

  const showFullSetup = duelId === null || setupOpen;
  const setupSummary = [
    MODES.find((m) => m.id === mode)?.label,
    mode === "palette_lock" ? PALETTES.find((p) => p.id === paletteId)?.name : null,
    matchupMode === "random"
      ? `Random 2 of ${enabledModels.length || models.length}`
      : "Picked models",
    blindMode ? "Blind" : "Open",
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="fit:flex fit:min-h-0 fit:flex-1 fit:flex-col">
      {/* Duel setup: full controls before the first duel, else a one-line bar */}
      {showFullSetup ? null : (
        <section
          aria-label="Duel setup"
          className="border border-line bg-panel px-3 py-1.5"
        >
          <form onSubmit={handleSubmit} className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => setSetupOpen(true)}
              aria-expanded={false}
              title={setupSummary}
              className="min-h-11 cursor-pointer border border-line-strong px-3.5 font-semibold text-paper hover:border-paper"
            >
              Edit setup
            </button>
            <span className="hidden max-w-[18rem] truncate font-mono text-xs uppercase tracking-[0.08em] text-muted xl:block">
              {setupSummary}
            </span>
            <label htmlFor="duel-prompt-bar" className="sr-only">
              Drawing prompt
            </label>
            <input
              id="duel-prompt-bar"
              type="text"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="Describe a scene to draw in vector JSON..."
              maxLength={500}
              className="h-11 min-w-0 flex-[1_1_240px] border border-line-strong bg-ink px-3.5 font-medium text-paper placeholder:text-muted focus:border-paper focus:outline-none"
            />
            <button
              type="submit"
              disabled={!prompt.trim() || !canDuel}
              className="min-h-11 cursor-pointer bg-paper px-5 font-display text-lg uppercase tracking-[0.05em] text-ink hover:bg-white disabled:cursor-not-allowed disabled:opacity-40"
            >
              {anyStreaming
                ? "Restart duel"
                : prompt.trim() === activePrompt
                  ? "Rematch"
                  : "Duel!"}
            </button>
            {anyStreaming ? (
              <button
                type="button"
                onClick={handleCancel}
                className="min-h-11 cursor-pointer border border-coral px-4 font-display text-lg uppercase tracking-[0.05em] text-coral hover:bg-coral/10"
              >
                Stop
              </button>
            ) : (
              <button
                type="button"
                onClick={handleNewDuel}
                className="min-h-11 cursor-pointer border border-line-strong px-4 font-display text-lg uppercase tracking-[0.05em] text-paper hover:border-paper"
              >
                New duel
              </button>
            )}
          </form>
        </section>
      )}
      <section
        aria-label="Duel setup"
        hidden={!showFullSetup}
        className="flex flex-col gap-3.5"
      >
        <form onSubmit={handleSubmit} className="flex flex-wrap gap-2.5">
          <label htmlFor="duel-prompt" className="sr-only">
            Drawing prompt
          </label>
          <input
            id="duel-prompt"
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder="Describe a scene to draw in vector JSON..."
            maxLength={500}
            className="h-14 min-w-0 flex-[1_1_320px] border border-line-strong bg-panel px-[18px] text-lg font-medium text-paper placeholder:text-muted focus:border-paper focus:outline-none"
          />
          <button
            type="submit"
            disabled={!prompt.trim() || !canDuel}
            className={`h-14 cursor-pointer bg-paper font-display text-xl uppercase tracking-[0.05em] text-ink hover:bg-white disabled:cursor-not-allowed disabled:opacity-40 ${
              anyStreaming ? "px-7" : "px-9"
            }`}
          >
            {anyStreaming ? "Restart duel" : "Duel!"}
          </button>
          {anyStreaming ? (
            <button
              type="button"
              onClick={handleCancel}
              className="h-14 cursor-pointer border border-coral bg-transparent px-[22px] font-display text-xl uppercase tracking-[0.05em] text-coral hover:bg-coral/10"
            >
              Stop
            </button>
          ) : null}
          {duelId !== null ? (
            <button
              type="button"
              onClick={() => setSetupOpen(false)}
              aria-expanded={true}
              className="h-14 cursor-pointer px-3 text-sm text-muted underline hover:text-paper"
            >
              Hide setup
            </button>
          ) : null}
        </form>

        <div className="flex flex-wrap items-center gap-x-7 gap-y-2.5">
          <div className="flex items-center gap-2.5">
            <span className={LABEL_CLS}>Mode</span>
            <div role="group" aria-label="Game mode" className="flex">
              {MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={mode === m.id}
                  onClick={() => setMode(m.id)}
                  className={segmentCls(mode === m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <span className={LABEL_CLS}>Roster</span>
            <div role="group" aria-label="Matchup" className="flex">
              <button
                type="button"
                aria-pressed={matchupMode === "random"}
                onClick={() => setMatchupMode("random")}
                className={segmentCls(matchupMode === "random")}
              >
                Random 2 of {enabledModels.length || models.length}
              </button>
              <button
                type="button"
                aria-pressed={matchupMode === "manual"}
                onClick={() => setMatchupMode("manual")}
                className={segmentCls(matchupMode === "manual")}
              >
                Pick models
              </button>
            </div>
          </div>

          <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 font-semibold">
            <input
              type="checkbox"
              checked={blindMode}
              onChange={(e) => {
                const next = e.target.checked;
                setBlindMode(next);
                if (!next) setRevealed(true);
              }}
              className="h-[18px] w-[18px] accent-paper"
            />
            Blind mode
          </label>

          <label className="inline-flex min-h-11 cursor-pointer items-center gap-2 font-semibold">
            <input
              type="checkbox"
              checked={showLiveStream}
              onChange={(e) => setShowLiveStream(e.target.checked)}
              className="h-[18px] w-[18px] accent-paper"
            />
            Live JSON console
          </label>

          <div className="flex flex-wrap items-center gap-2">
            <span className={LABEL_CLS}>Presets</span>
            {PRESET_PROMPTS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                aria-pressed={prompt === preset.prompt}
                onClick={() => setPrompt(preset.prompt)}
                className={`min-h-11 cursor-pointer rounded-[22px] border px-3.5 text-paper ${
                  prompt === preset.prompt
                    ? "border-paper bg-line"
                    : "border-line-strong bg-transparent hover:border-paper"
                }`}
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>

        {mode === "palette_lock" || matchupMode === "manual" ? (
          <div className="flex flex-wrap items-center gap-x-7 gap-y-2.5">
            {mode === "palette_lock" ? (
              <div className="flex flex-wrap items-center gap-2.5">
                <span className={LABEL_CLS}>Palette</span>
                <div role="group" aria-label="Locked palette" className="flex flex-wrap">
                  {PALETTES.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      aria-pressed={paletteId === p.id}
                      onClick={() => setPaletteId(p.id)}
                      className={`${segmentCls(paletteId === p.id)} inline-flex items-center gap-2`}
                    >
                      {p.name}
                      <span aria-hidden="true" className="inline-flex gap-0.5">
                        {p.colors.map((hex) => (
                          <span
                            key={hex}
                            className="h-3 w-3 border border-line-strong"
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            {matchupMode === "manual" ? (
              <div className="flex flex-wrap items-center gap-2.5">
                <label htmlFor="manual-model-a" className={LABEL_CLS}>
                  Corner A
                </label>
                <select
                  id="manual-model-a"
                  value={manualModelA}
                  onChange={(e) => handleSelectManualA(e.target.value as ModelId)}
                  disabled={!canDuel}
                  className={SELECT_CLS}
                >
                  {enabledModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName} ({m.modelName})
                    </option>
                  ))}
                </select>
                <span aria-hidden="true" className="font-display text-xl">
                  <span className="text-corner-a">V</span>
                  <span className="text-corner-b">S</span>
                </span>
                <label htmlFor="manual-model-b" className={LABEL_CLS}>
                  Corner B
                </label>
                <select
                  id="manual-model-b"
                  value={manualModelB}
                  onChange={(e) => handleSelectManualB(e.target.value as ModelId)}
                  disabled={!canDuel}
                  className={SELECT_CLS}
                >
                  {enabledModels.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.displayName} ({m.modelName})
                    </option>
                  ))}
                </select>
                {blindMode ? (
                  <span className="text-sm text-muted">
                    Blind mode shuffles which corner each model takes.
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Bout headline */}
      <div className="mt-[30px] mb-5 flex flex-col gap-2 fit:mt-4 fit:mb-3 fit:gap-1">
        <p className="m-0 flex items-center gap-2.5 font-mono text-xs uppercase tracking-[0.1em] text-muted">
          {anyStreaming ? (
            <span
              aria-hidden="true"
              className="status-pulse h-2 w-2 rounded-full bg-coral"
            />
          ) : null}
          {kicker}
        </p>
        <h1
          title={activePrompt || prompt}
          className="m-0 font-display text-[clamp(34px,5vw,64px)] leading-[1.02] font-normal tracking-[0.01em] text-balance uppercase fit:line-clamp-1 fit:text-[clamp(28px,3vw,44px)]"
        >
          {activePrompt || prompt || "Untitled bout"}
        </h1>
      </div>

      {/* Arena */}
      <section
        aria-label="Arena"
        className="flex flex-wrap items-stretch gap-6 fit:grid fit:min-h-0 fit:flex-1 fit:grid-cols-[minmax(0,4fr)_minmax(240px,1.6fr)_minmax(0,4fr)] fit:grid-rows-[auto_minmax(18rem,1fr)_auto] fit:gap-y-0"
      >
        {([0, 1, "center"] as const).map((slotIdx) => {
          if (slotIdx === "center") return centerColumn;
          const letter = slotLetter(slotIdx);
          const corner: Corner = slotIdx === 0 ? "a" : "b";
          const modelInfo = activePair[slotIdx];
          const stream = slotStreams[slotIdx];
          const view = slotViews[slotIdx];
          const isStreaming = isStreamActive(stream.status);

          const activeSnapshot =
            view.viewedAttempt === 1 ? stream.attempt1 : stream.attempt2;

          let displayedShapes: readonly PreviewShapeEntry[];
          let displayedBackground: string | null;
          let displayedTitle: string | undefined;

          if (isStreaming && view.viewedAttempt === stream.currentAttempt) {
            displayedShapes = stream.livePreviewShapes;
            displayedBackground = stream.liveBackground;
            displayedTitle = activePrompt || undefined;
          } else if (activeSnapshot) {
            displayedShapes = activeSnapshot.previewShapes;
            displayedBackground = activeSnapshot.background;
            displayedTitle = activeSnapshot.drawing?.title ?? activePrompt;
          } else {
            displayedShapes = stream.livePreviewShapes;
            displayedBackground = stream.liveBackground;
            displayedTitle = activePrompt || undefined;
          }

          const effectiveScrubCount =
            !isStreaming && view.scrubCount !== null
              ? Math.min(view.scrubCount, displayedShapes.length)
              : displayedShapes.length;

          const errorShapeIndices = new Set<number>();
          if (activeSnapshot && activeSnapshot.status === "validation_failed") {
            for (const err of activeSnapshot.errors) {
              if (err.shapeIndex !== undefined) {
                errorShapeIndices.add(err.shapeIndex);
              }
            }
          }

          const isIdleRandom = duelId === null && matchupMode === "random";
          const headerTitle = hideIdentities
            ? `Model ${letter}`
            : isIdleRandom
              ? `Model ${letter}`
              : modelInfo.displayName;
          const headerSub = hideIdentities
            ? "identity hidden"
            : isIdleRandom
              ? `random pick on Duel!`
              : modelInfo.modelName;
          const isWinner = revealed && currentDuelVote === modelInfo.id;
          const chip = describeStatus(stream.status, corner);

          return (
            <article
              key={`slot-${letter}`}
              className={`flex min-w-0 flex-[1_1_420px] flex-col bg-panel fit:row-span-3 fit:row-start-1 ${
                slotIdx === 0 ? "fit:col-start-1" : "fit:col-start-3"
              } fit:grid fit:min-h-0 fit:grid-rows-subgrid ${
                isWinner
                  ? `border border-line outline-[3px] -outline-offset-[3px] outline-solid ${CORNER_OUTLINE[corner]}`
                  : "border border-line"
              }`}
            >
              <header
                className={`flex flex-wrap items-center justify-between gap-3 px-5 py-2.5 text-ink ${CORNER_BG[corner]}`}
              >
                <div className="flex min-w-0 items-center gap-3.5">
                  <span aria-hidden="true" className="font-display text-[56px] leading-none">
                    {letter}
                  </span>
                  <div className="min-w-0">
                    <h2 className="m-0 font-display text-[22px] font-normal tracking-[0.04em] uppercase">
                      {headerTitle}
                    </h2>
                    <p className="m-0 font-mono text-xs">{headerSub}</p>
                  </div>
                </div>
                {isWinner ? (
                  <span className="inline-flex -rotate-3 items-center bg-ink px-3.5 py-2 font-display text-lg tracking-[0.08em] uppercase text-paper">
                    <span className={corner === "a" ? "text-corner-a" : "text-corner-b"}>
                      Voted winner
                    </span>
                  </span>
                ) : (
                  <span
                    aria-live="polite"
                    className="inline-flex items-center gap-2 bg-ink px-3 py-2 font-mono text-xs text-paper"
                  >
                    <span
                      aria-hidden="true"
                      className={`h-2 w-2 rounded-full ${chip.dot} ${chip.pulsing ? "status-pulse" : ""}`}
                    />
                    {chip.label}
                  </span>
                )}
              </header>

              <InspectorStrip
                key={`${duelId ?? "idle"}-${letter}-${modelInfo.id}`}
                corner={corner}
                stream={stream}
                viewedAttempt={view.viewedAttempt}
                onSelectAttempt={(attempt) =>
                  updateSlotView(slotIdx, {
                    viewedAttempt: attempt,
                    scrubCount: null,
                  })
                }
                displayedShapes={displayedShapes}
                displayedBackground={displayedBackground}
                displayedTitle={displayedTitle}
                scrubCount={effectiveScrubCount}
                onScrubChange={(count) =>
                  updateSlotView(slotIdx, { scrubCount: count })
                }
                highlightedIndex={view.hoveredIndex}
                onHoverShape={(idx) =>
                  updateSlotView(slotIdx, { hoveredIndex: idx })
                }
                hideMetrics={hideIdentities}
                showLiveStream={showLiveStream}
                inspectOpen={inspectSlot === slotIdx}
                onInspectOpenChange={(open) =>
                  setInspectSlot(open ? slotIdx : null)
                }
                exportBaseName={
                  hideIdentities
                    ? `model-${letter.toLowerCase()}`
                    : modelInfo.id
                }
                canvas={
                  <SvgCanvas
                    shapes={displayedShapes}
                    background={displayedBackground}
                    title={displayedTitle}
                    visibleCount={effectiveScrubCount}
                    errorShapeIndices={errorShapeIndices}
                    highlightedIndex={view.hoveredIndex}
                    onHoverShape={(idx) =>
                      updateSlotView(slotIdx, { hoveredIndex: idx })
                    }
                    animatePopIn={isStreaming}
                    emptyLabel={
                      stream.status === "streaming_1"
                        ? "Thinking & streaming shapes..."
                        : stream.status === "retrying_2"
                          ? "Retrying with validation feedback..."
                          : stream.status === "provider_error"
                            ? "Provider error"
                            : "Press Duel! to start"
                    }
                  />
                }
              />
            </article>
          );
        })}
      </section>
    </div>
  );
}

function CenterColumn({
  awaitingVote,
  showTape,
  tapeStats,
  rulesConstraints,
  voteIds,
  hideIdentities,
  onVote,
  onReveal,
  onNewDuel,
}: {
  awaitingVote: boolean;
  showTape: boolean;
  tapeStats: [TapeStats, TapeStats];
  rulesConstraints: ReturnType<typeof resolveConstraintsForMode>;
  voteIds: [ModelId, ModelId];
  hideIdentities: boolean;
  onVote: (choice: VoteChoice) => void;
  onReveal: () => void;
  onNewDuel: (() => void) | null;
}) {
  return (
        <div
          className="flex min-w-0 basis-full flex-col items-center justify-center-safe gap-6 py-2 fit:col-start-2 fit:row-span-3 fit:row-start-1 fit:min-h-0 fit:gap-4 fit:overflow-y-auto"
        >
          {awaitingVote ? (
            <>
              <VsMark size="lg" />
              <div className="flex w-full max-w-sm flex-col items-center gap-3 text-center">
                <h2 className="m-0 font-display text-[26px] leading-[1.1] font-normal tracking-[0.03em] uppercase">
                  Who drew it better?
                </h2>
                <p className="m-0 text-sm text-muted">
                  Voting reveals both models and their metrics.
                </p>
                {(["a", "b"] as const).map((corner, idx) => (
                  <button
                    key={corner}
                    type="button"
                    onClick={() => onVote(voteIds[idx]!)}
                    className={`flex min-h-14 w-full cursor-pointer items-center justify-center font-display text-[28px] tracking-[0.05em] uppercase text-ink hover:brightness-110 ${CORNER_BG[corner]}`}
                  >
                    Vote {corner.toUpperCase()}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => onVote("tie")}
                  className="min-h-12 w-full cursor-pointer border-2 border-paper bg-transparent px-4 font-display text-lg tracking-[0.05em] uppercase text-paper hover:bg-paper hover:text-ink"
                >
                  It&apos;s a tie
                </button>
                <button
                  type="button"
                  onClick={onReveal}
                  className="inline-flex min-h-11 cursor-pointer items-center text-sm text-muted underline hover:text-paper"
                >
                  Reveal without voting
                </button>
              </div>
            </>
          ) : showTape ? (
            <>
              <VsMark size="md" />
              <TaleOfTheTape stats={tapeStats} />
              {onNewDuel ? (
                <button
                  type="button"
                  onClick={onNewDuel}
                  className="min-h-12 w-full max-w-md cursor-pointer border-2 border-paper font-display text-xl tracking-[0.05em] uppercase text-paper hover:bg-paper hover:text-ink"
                >
                  New duel
                </button>
              ) : null}
            </>
          ) : (
            <>
              <VsMark size="lg" />
              <div className="flex flex-col items-center gap-2.5 text-center">
                <h2 className="m-0 font-mono text-xs font-semibold tracking-[0.1em] uppercase text-muted">
                  Rules of the bout
                </h2>
                <ul className="m-0 flex list-none flex-col gap-1.5 p-0 font-semibold">
                  <li>
                    {rulesConstraints.minShapes}–{rulesConstraints.maxShapes} shapes
                  </li>
                  <li>viewBox 400×400</li>
                  <li>3-stage validator</li>
                  <li>Max 1 retry</li>
                  {hideIdentities ? (
                    <li className="font-mono text-xs font-normal text-muted">
                      Metrics hidden until reveal
                    </li>
                  ) : null}
                  {rulesConstraints.allowedPalette ? (
                    <li className="flex flex-col items-center gap-1.5">
                      Palette lock
                      <span className="flex flex-wrap justify-center gap-1">
                        {rulesConstraints.allowedPalette.map((hex) => (
                          <span
                            key={hex}
                            title={hex}
                            className="h-4 w-4 border border-line-strong"
                            style={{ backgroundColor: hex }}
                          />
                        ))}
                      </span>
                    </li>
                  ) : null}
                </ul>
              </div>
            </>
          )}
        </div>
  );
}
