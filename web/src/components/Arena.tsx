import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  getModelCatalogSpec,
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
import { InspectorStrip } from "./InspectorStrip";
import { SvgCanvas } from "./SvgCanvas";

const VOTES_STORAGE_KEY = "doodle-duel:blind-votes:v1";

type VoteChoice = ModelId | "tie";
type MatchupMode = "random" | "manual";

interface BlindVoteRecord {
  duelId: string;
  prompt: string;
  mode: GameMode;
  winner: VoteChoice;
  participants?: [ModelId, ModelId];
  votedAt: string;
}

function loadVotes(): BlindVoteRecord[] {
  try {
    const raw = localStorage.getItem(VOTES_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as BlindVoteRecord[]) : [];
  } catch {
    return [];
  }
}

function saveVotes(votes: BlindVoteRecord[]): void {
  try {
    localStorage.setItem(VOTES_STORAGE_KEY, JSON.stringify(votes));
  } catch {
    // Ignore storage quota errors
  }
}

function isStreamActive(status: ModelStreamState["status"]): boolean {
  return status === "streaming_1" || status === "retrying_2";
}

function isStreamDone(status: ModelStreamState["status"]): boolean {
  return (
    status === "pass_attempt_1" ||
    status === "pass_attempt_2" ||
    status === "failed" ||
    status === "provider_error" ||
    status === "stopped"
  );
}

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

interface ArenaProps {
  models: readonly PublicModelInfo[];
}

export function Arena({ models }: ArenaProps) {
  const enabledModels = useMemo(
    () => models.filter((m) => m.configured),
    [models],
  );
  const canDuel = enabledModels.length >= 2;

  const [mode, setMode] = useState<GameMode>("free_draw");
  const [paletteId, setPaletteId] = useState<string>(PALETTES[0]!.id);
  const [blindMode, setBlindMode] = useState<boolean>(true);
  const [showLiveStream, setShowLiveStream] = useState<boolean>(true);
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
  const [activePair, setActivePair] = useState<[PublicModelInfo, PublicModelInfo]>(
    () => [models[0]!, models[2] ?? models[1] ?? models[0]!],
  );
  const [revealed, setRevealed] = useState<boolean>(false);
  const [currentDuelVote, setCurrentDuelVote] = useState<VoteChoice | null>(null);
  const [votes, setVotes] = useState<BlindVoteRecord[]>(() => loadVotes());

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

  const activeConstraints = useMemo(
    () => resolveConstraintsForMode(mode, paletteId),
    [mode, paletteId],
  );

  const anyStreaming =
    isStreamActive(slotAStream.state.status) ||
    isStreamActive(slotBStream.state.status);
  const bothDone =
    duelId !== null &&
    isStreamDone(slotAStream.state.status) &&
    isStreamDone(slotBStream.state.status);

  const hideIdentities = blindMode && !revealed && duelId !== null;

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
    setActivePair(pair);
    setRevealed(!blindMode);
    setCurrentDuelVote(null);
    setSlotViews([DEFAULT_SLOT_VIEW, DEFAULT_SLOT_VIEW]);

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

  const handleVote = (winner: VoteChoice) => {
    if (!duelId || currentDuelVote !== null) return;
    const record: BlindVoteRecord = {
      duelId,
      prompt: activePrompt,
      mode: activeMode,
      winner,
      participants: [activePair[0].id, activePair[1].id],
      votedAt: new Date().toISOString(),
    };
    const nextVotes = [record, ...votes];
    setVotes(nextVotes);
    saveVotes(nextVotes);
    setCurrentDuelVote(winner);
    setRevealed(true);
  };

  const handleClearVotes = () => {
    setVotes([]);
    saveVotes([]);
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

  const tally = useMemo(() => {
    const byModel = new Map<string, number>();
    let ties = 0;
    for (const v of votes) {
      if (v.winner === "tie") {
        ties++;
      } else {
        byModel.set(v.winner, (byModel.get(v.winner) ?? 0) + 1);
      }
    }
    const items = [...byModel.entries()]
      .map(([id, wins]) => ({
        id,
        label:
          models.find((m) => m.id === id)?.displayName ??
          getModelCatalogSpec(id)?.displayName ??
          id,
        wins,
      }))
      .sort((a, b) => b.wins - a.wins);
    return { items, ties };
  }, [votes, models]);

  const updateSlotView = (slotIdx: 0 | 1, patch: Partial<SlotViewState>) => {
    setSlotViews((prev) =>
      slotIdx === 0
        ? [{ ...prev[0], ...patch }, prev[1]]
        : [prev[0], { ...prev[1], ...patch }],
    );
  };

  return (
    <div className="space-y-5">
      {/* Control Panel */}
      <section className="space-y-3.5 rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        {/* Mode pills + Blind Mode toggle + Scoreboard */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Mode
            </span>
            {(
              [
                { id: "free_draw", label: "Free Draw" },
                { id: "ten_shapes", label: "10 Shapes" },
                { id: "palette_lock", label: "Palette Lock" },
              ] as const
            ).map((m) => (
              <button
                key={m.id}
                type="button"
                aria-pressed={mode === m.id}
                onClick={() => setMode(m.id)}
                className={`rounded-lg border px-3 py-1 text-xs font-semibold transition-colors ${
                  mode === m.id
                    ? "border-cyan-400/60 bg-cyan-500/20 text-cyan-200"
                    : "border-slate-700 bg-slate-950/60 text-slate-300 hover:border-slate-600 hover:text-white"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-200">
              <input
                type="checkbox"
                checked={showLiveStream}
                onChange={(e) => setShowLiveStream(e.target.checked)}
                className="h-4 w-4 rounded"
              />
              <span>Live Stream</span>
            </label>

            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-200">
              <input
                type="checkbox"
                checked={blindMode}
                onChange={(e) => {
                  const next = e.target.checked;
                  setBlindMode(next);
                  if (!next) setRevealed(true);
                }}
                className="h-4 w-4 rounded"
              />
              <span>Blind Mode</span>
            </label>

            {votes.length > 0 ? (
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/70 px-2.5 py-1 text-[11px] text-slate-300">
                {tally.items.map((item, idx) => (
                  <span key={item.id} className="inline-flex items-center gap-1.5">
                    {idx > 0 ? <span className="text-slate-600">·</span> : null}
                    <span className="font-semibold text-cyan-300">
                      {item.label} {item.wins}
                    </span>
                  </span>
                ))}
                {tally.ties > 0 ? (
                  <>
                    {tally.items.length > 0 ? (
                      <span className="text-slate-600">·</span>
                    ) : null}
                    <span className="text-slate-400">Ties {tally.ties}</span>
                  </>
                ) : null}
                <button
                  type="button"
                  onClick={handleClearVotes}
                  className="ml-1 text-slate-500 hover:text-slate-300"
                  title="Clear saved blind votes"
                >
                  Clear
                </button>
              </div>
            ) : null}
          </div>
        </div>

        {/* Matchup selector: Random 2 distinct models vs Manual pick */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Roster
          </span>
          <button
            type="button"
            aria-pressed={matchupMode === "random"}
            onClick={() => setMatchupMode("random")}
            className={`rounded-lg border px-3 py-1 text-xs font-semibold transition-colors ${
              matchupMode === "random"
                ? "border-fuchsia-400/60 bg-fuchsia-500/20 text-fuchsia-200"
                : "border-slate-700 bg-slate-950/60 text-slate-300 hover:border-slate-600"
            }`}
          >
            Random 2 Models ({enabledModels.length} pool)
          </button>
          <button
            type="button"
            aria-pressed={matchupMode === "manual"}
            onClick={() => setMatchupMode("manual")}
            className={`rounded-lg border px-3 py-1 text-xs font-semibold transition-colors ${
              matchupMode === "manual"
                ? "border-fuchsia-400/60 bg-fuchsia-500/20 text-fuchsia-200"
                : "border-slate-700 bg-slate-950/60 text-slate-300 hover:border-slate-600"
            }`}
          >
            Pick Models
          </button>

          {matchupMode === "random" ? (
            <span className="text-[11px] text-slate-400">
              Picks any 2 distinct models from{" "}
              {enabledModels.length > 0
                ? enabledModels.map((m) => m.displayName).join(", ")
                : models.map((m) => m.displayName).join(", ")}
            </span>
          ) : (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <label htmlFor="manual-model-a" className="sr-only">
                Model A
              </label>
              <select
                id="manual-model-a"
                value={manualModelA}
                onChange={(e) => handleSelectManualA(e.target.value as ModelId)}
                disabled={!canDuel}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200 focus:border-cyan-400 focus:outline-none"
              >
                {enabledModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} ({m.modelName})
                  </option>
                ))}
              </select>
              <span className="text-slate-500 font-semibold">vs</span>
              <label htmlFor="manual-model-b" className="sr-only">
                Model B
              </label>
              <select
                id="manual-model-b"
                value={manualModelB}
                onChange={(e) => handleSelectManualB(e.target.value as ModelId)}
                disabled={!canDuel}
                className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200 focus:border-cyan-400 focus:outline-none"
              >
                {enabledModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName} ({m.modelName})
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>

        {/* Palette selector when Palette Lock is active */}
        {mode === "palette_lock" ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Palette
            </span>
            {PALETTES.map((p) => (
              <button
                key={p.id}
                type="button"
                aria-pressed={paletteId === p.id}
                onClick={() => setPaletteId(p.id)}
                className={`inline-flex items-center gap-2 rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors ${
                  paletteId === p.id
                    ? "border-amber-400/60 bg-amber-500/15 text-amber-200"
                    : "border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700"
                }`}
              >
                <span>{p.name}</span>
                <span className="inline-flex items-center gap-0.5">
                  {p.colors.map((hex) => (
                    <span
                      key={hex}
                      className="h-3 w-3 rounded-full border border-slate-700"
                      style={{ backgroundColor: hex }}
                      title={hex}
                    />
                  ))}
                </span>
              </button>
            ))}
          </div>
        ) : null}

        {/* 4 Preset Prompt Pills */}
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400">
            Presets
          </span>
          {PRESET_PROMPTS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => setPrompt(preset.prompt)}
              className={`rounded-full border px-3 py-1 text-xs transition-colors ${
                prompt === preset.prompt
                  ? "border-slate-500 bg-slate-800 text-white"
                  : "border-slate-800 bg-slate-950/60 text-slate-300 hover:border-slate-700 hover:text-white"
              }`}
            >
              {preset.label}
            </button>
          ))}
        </div>

        {/* Prompt Input Form */}
        <form onSubmit={handleSubmit} className="flex flex-col gap-2 sm:flex-row">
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
            className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-slate-100 placeholder:text-slate-500 focus:border-cyan-400 focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={!prompt.trim() || !canDuel}
              className="w-full sm:w-auto rounded-lg bg-cyan-500 px-5 py-2.5 text-sm font-bold text-slate-950 transition-colors hover:bg-cyan-400 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {anyStreaming ? "Restart Duel" : "Duel!"}
            </button>
            {anyStreaming ? (
              <button
                type="button"
                onClick={handleCancel}
                className="rounded-lg border border-rose-500/40 bg-rose-500/15 px-3.5 py-2.5 text-sm font-semibold text-rose-200 transition-colors hover:bg-rose-500/25"
              >
                Stop
              </button>
            ) : null}
          </div>
        </form>

        {/* Active Rules Strip */}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-400">
          <span className="font-semibold text-slate-300">Active Rules:</span>
          <span>
            {activeConstraints.minShapes}–{activeConstraints.maxShapes} shapes
          </span>
          <span className="text-slate-600">|</span>
          <span>viewBox 400×400</span>
          <span className="text-slate-600">|</span>
          <span>3-stage validator + max 1 retry</span>
          {activeConstraints.allowedPalette ? (
            <>
              <span className="text-slate-600">|</span>
              <span className="inline-flex items-center gap-1.5">
                Palette Lock:
                {activeConstraints.allowedPalette.map((hex) => (
                  <span
                    key={hex}
                    className="inline-flex items-center gap-1 rounded bg-slate-950 px-1.5 py-0.5 font-mono text-[10px] text-slate-300"
                  >
                    <span
                      className="h-2.5 w-2.5 rounded-full border border-slate-700"
                      style={{ backgroundColor: hex }}
                    />
                    {hex}
                  </span>
                ))}
              </span>
            </>
          ) : null}
        </div>
      </section>

      {/* Dual-Canvas Arena Grid */}
      <section className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {([0, 1] as const).map((slotIdx) => {
          const slotLetter = slotIdx === 0 ? "A" : "B";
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
            ? `Model ${slotLetter} (Hidden)`
            : isIdleRandom
              ? `Model ${slotLetter} (Random on Duel)`
              : modelInfo.displayName;
          const headerSub = hideIdentities
            ? "Blind Arena"
            : isIdleRandom
              ? `Drawn from ${enabledModels.length || models.length} models`
              : modelInfo.modelName;
          const isWinner = revealed && currentDuelVote === modelInfo.id;

          return (
            <article
              key={`slot-${slotLetter}`}
              className={`flex flex-col gap-3 rounded-xl border p-4 transition-colors ${
                isWinner
                  ? "border-emerald-500/60 bg-slate-900/90"
                  : "border-slate-800 bg-slate-900/60"
              }`}
            >
              <header className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex h-6 w-6 items-center justify-center rounded-md text-xs font-bold ${
                      slotLetter === "A"
                        ? "bg-cyan-500/20 text-cyan-300"
                        : "bg-fuchsia-500/20 text-fuchsia-300"
                    }`}
                  >
                    {slotLetter}
                  </span>
                  <div>
                    <h2 className="text-sm font-bold text-slate-100">
                      {headerTitle}
                      {isWinner ? (
                        <span className="ml-2 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                          Voted Winner
                        </span>
                      ) : null}
                    </h2>
                    <p className="font-mono text-[11px] text-slate-400">
                      {headerSub}
                    </p>
                  </div>
                </div>

                {displayedBackground ? (
                  <span className="inline-flex items-center gap-1.5 rounded border border-slate-800 bg-slate-950 px-2 py-0.5 font-mono text-[11px] text-slate-400">
                    <span
                      className="h-2.5 w-2.5 rounded-full border border-slate-700"
                      style={{ backgroundColor: displayedBackground }}
                    />
                    {displayedBackground}
                  </span>
                ) : null}
              </header>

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

              <InspectorStrip
                key={`${duelId ?? "idle"}-${slotLetter}-${modelInfo.id}`}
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
                exportBaseName={
                  hideIdentities
                    ? `model-${slotLetter.toLowerCase()}`
                    : modelInfo.id
                }
              />

              {/* Blind Mode Vote Button per card */}
              {hideIdentities && bothDone ? (
                <button
                  type="button"
                  onClick={() => handleVote(modelInfo.id)}
                  className="w-full rounded-lg border border-cyan-500/40 bg-cyan-500/15 py-2 text-xs font-bold text-cyan-200 transition-colors hover:bg-cyan-500/25"
                >
                  Vote Model {slotLetter}
                </button>
              ) : null}
            </article>
          );
        })}
      </section>

      {/* Blind Mode Tie / Reveal Action Bar */}
      {hideIdentities && bothDone ? (
        <div className="flex flex-wrap items-center justify-center gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-3">
          <span className="text-xs text-slate-300">
            Vote to reveal which 2 models drew these &amp; show live metrics:
          </span>
          <button
            type="button"
            onClick={() => handleVote("tie")}
            className="rounded-lg border border-slate-700 bg-slate-800 px-4 py-1.5 text-xs font-semibold text-slate-200 transition-colors hover:bg-slate-700"
          >
            It&apos;s a Tie
          </button>
          <button
            type="button"
            onClick={() => setRevealed(true)}
            className="text-xs font-medium text-slate-400 underline underline-offset-2 hover:text-slate-200"
          >
            Reveal without voting
          </button>
        </div>
      ) : null}
    </div>
  );
}
