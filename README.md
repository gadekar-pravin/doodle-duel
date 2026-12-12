# Doodle Duel

> *Two language models. One prompt. Watch them draw in JSON.*

Doodle Duel pits **Gemini 3.8 Flash** and **Claude Haiku** side by side to draw the same prompt using only structured JSON vector geometry (`400 × 400` SVG coordinate space). Shapes stream live onto dual canvases as tokens arrive, pass a three-stage validator (Raw JSON → Zod Schema → Semantic/Task Constraints) with at most one automatic self-healing retry, and are evaluated across a repeatable 12-task baseline suite.

## Quick Start

1. **Install dependencies:**
   ```bash
   npm install
   ```
2. **Configure API keys:**
   ```bash
   cp .env.example .env
   ```
   Fill in `GEMINI_API_KEY` and `ANTHROPIC_API_KEY` in `.env` (keys stay server-side in the Hono API proxy).
3. **Run the app locally (API + Vite frontend):**
   ```bash
   npm run dev
   ```
   Open `http://localhost:5173`. The top bar runs a `/api/health` preflight check automatically.

## How It Works

The models never send an image. They only describe a picture as JSON. The server builds the prompt, streams both replies, checks them, and retries once on failure. The browser then draws the shapes as SVG.

```mermaid
flowchart TD
    A["You press <b>Duel!</b><br/>(prompt + mode only)"] --> B["Server resolves task rules<br/>(shape count, palette)"]
    B --> C["Build prompt:<br/>instructions + JSON drawing schema + rules"]
    C --> D["Call 2 random models in parallel<br/>(Gemini / Claude), streaming"]
    D --> E["Incremental parser pulls out<br/>each finished shape"]
    E -->|"shape_preview (SSE)"| L["Browser draws shapes live"]
    D --> F{"Validate full reply<br/>1. strict JSON<br/>2. Zod schema<br/>3. drawing rules"}
    F -->|valid| G["Final drawing sent to browser"]
    F -->|"failed, attempt 1"| H["Send errors back to the model<br/>and ask again"]
    H --> D
    F -->|"failed, attempt 2"| I["Marked failed<br/>(errors shown in inspector)"]
    G --> J["Browser renders JSON as SVG"]
    I --> J
    J --> K["You vote blind,<br/>then names, time, tokens and cost are revealed"]
```

The Benchmark tab runs the same pipeline on 12 fixed tasks to compare how often each model follows the format and rules.

## Features

- **Dual-Canvas Streaming Arena:** Independent `POST /api/draw/stream` SSE streams per model render shapes live as JSON objects close via a depth-aware incremental parser (`shared/incremental-parser.ts`), then reconcile against the validated drawing on completion.
- **Game Modes:**
  - **Free Draw** (`3–40` shapes, 4 preset prompt pills or any custom prompt)
  - **10 Shapes Only** (`3–10` shapes)
  - **Palette Lock** (restricts `background`, `fill`, and `stroke` hex colors to a curated 4- or 5-color palette)
  - **Blind Mode (combinable, default ON):** Randomizes left/right placement and hides model names, live metrics, and raw provider error details until you vote (`Model A`, `Model B`, or `Tie`). Votes persist in `localStorage`.
- **Validation & Self-Healing Inspector:**
  - Three-stage validator: Stage 1 strict `JSON.parse` (no fence stripping) → Stage 2 Zod `DrawingSchema` → Stage 3 visibility, non-degenerate geometry, bounds, distinct colors, Palette Lock, and required primitive types.
  - Visual `[Attempt 1 (Failed)]` ↔ `[Attempt 2 (Healed)]` diff toggle with red dashed outlines on offending shapes, post-completion layer replay scrubber, hover-to-highlight JSON drawer, and XML-escaped `.svg` export.
- **Read-Only Benchmark Gallery:** Loads saved JSONL logs from `benchmarks/results/`, renders side-by-side SVG thumbnails for all 12 tasks (`T01`–`T12`), supports blind `0 / 1 / 2` visual scoring, and exports the Markdown metrics table in one click.

## Baseline Benchmark Results (12 Tasks)

Executed sequentially via `npm run benchmark -- --runs 1 --delay-ms 800` and saved in [benchmarks/results/2026-12-12T11-03-20Z.jsonl](benchmarks/results/2026-12-12T11-03-20Z.jsonl).

- **Pinned run settings:** `promptVersion: v1`, symmetric prompt-only JSON (`jsonMode: prompt`, no server-side schema enforcement), `maxOutputTokens: 4096`.
- **Provider settings:** Gemini 3.8 Flash (`gemini-3.8-flash`, `temperature: 0.2`, `thinkingLevel: LOW`); Claude Haiku (`claude-haiku-5-5`, `temperature` omitted because the API rejects `temperature` on Haiku 5.5/4.5).
- **Pricing rates used:** Gemini `$0.75 / $3.75` per 1M input/output tokens (thoughts billed as output); Claude Haiku `$1.00 / $5.00` per 1M input/output tokens (`output_tokens` already includes `thinking_tokens`).
- **Scope note:** Automated columns measure JSON, schema, and task-constraint compliance — not visual art quality. Use the **Benchmark** tab's **Blind 0/1/2 Scoring Mode** to score visual quality blind and copy the updated Markdown table.

| Model | Validated Task Success | Raw JSON (A1 / Final) | Schema-Valid (A1 / Final) | Retry Recovery | Avg TTFS (ms) | Median / Max Latency (ms) | Total Cost (Tokens, tok/s) | Blind Visual Avg (0–2) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Gemini 3.8 Flash (`gemini-3.8-flash`) | 12/12 (100%) | 100% / 100% | 100% / 100% | 0/0 | 4276 | 6992 / 14835 | $0.0616 (26.6k tok, 153.7 t/s) | —/2.0 |
| Claude Haiku (`claude-haiku-5-5`) | 12/12 (100%) | 100% / 100% | 92% / 100% | 2/2 | 4068 | 6044 / 10743 | $0.1191 (41.0k tok, 252.2 t/s) | —/2.0 |

### Observed Self-Healing Recoveries
- **`T01` (`claude-haiku-5-5`):** Attempt 1 failed Stage 3 (`shapes[4]: Open "curve" shape must have a visible hex stroke with strokeWidth > 0.`) and healed on Attempt 2 (`pass_attempt_2`).
- **`T02` (`claude-haiku-5-5`):** Attempt 1 failed Stage 2 (`shapes[10].width` and `shapes[10].height` `<= 0`) and healed on Attempt 2 (`pass_attempt_2`).

## Scripts

- `npm run dev` — Starts Hono API proxy (`http://localhost:3001`) and Vite dev server (`http://localhost:5173`) concurrently.
- `npm run build` — Runs `tsc --noEmit` and builds the frontend into `dist/web/`.
- `npm run typecheck` — Type-checks shared, server, web, benchmark, and test code.
- `npm test` — Runs the Vitest suite (`tests/*.test.ts`).
- `npm run benchmark -- [--runs 1] [--tasks T01,T06] [--models gemini-3.8-flash,claude-haiku]` — Runs the sequential CLI baseline suite and writes a timestamped JSONL log to `benchmarks/results/`.
