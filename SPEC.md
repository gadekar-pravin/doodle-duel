# Doodle Duel — Technical Specification

> *Two language models. One prompt. Watch them draw in JSON.*
>
> Two text-only LLMs (**Gemini 3.8 Flash** and **Claude Haiku**) compete side-by-side to draw the same prompt using only structured JSON vector geometry. Shapes stream live onto dual SVG canvases as tokens arrive, pass strict schema and constraint validation (with automatic single-retry self-healing), and get benchmarked across a repeatable 12-task baseline suite.

---

## 1. Assignment Requirements Mapping

| Assignment Requirement | How Doodle Duel Fulfills It |
| --- | --- |
| **New web app (or Chrome extension)** | Full-stack web app (React + TypeScript + Vite frontend, lightweight Node/TypeScript API proxy). |
| **Connect to Gemini Flash + second LLM** | Pluggable provider adapter connecting **Gemini 3.8 Flash** (`gemini-3.8-flash` via `@google/genai`) and **Claude Haiku** (`claude-haiku-5-5` or `claude-haiku-4-5` via `@anthropic-ai/sdk`, configurable via `.env`). |
| **Streaming output as it arrives** | Independent per-model streaming `fetch` (SSE) parses shape objects incrementally so each shape renders onto the canvas live as tokens arrive. |
| **Strict JSON schema + validate every reply + retry once with error** | Three-stage validator (Raw JSON → Zod Schema → Semantic/Task Constraints). Validation failures appear in a live inspector strip and trigger **at most one** retry containing the exact validation errors. |
| **Baseline task set on 2 models + metrics table** | 12-task CLI benchmark runner + read-only visual gallery recording validated task success, raw/schema-valid JSON rates, retry recovery, latency, token usage, API cost, and optional blind visual quality scores. |

---

## 2. Core Experience & Game Modes

### 2.1 Dual-Canvas Arena
Both models receive the same prompt and target a fixed **`400 × 400`** SVG coordinate space (`(0,0)` top-left, `(400,400)` bottom-right).

```text
+-----------------------------------------------------------------------------+
|  DOODLE DUEL — Watch LLMs draw in JSON   [Arena]  [Benchmark]  [Health: OK] |
+-----------------------------------------------------------------------------+
|  Mode: [Free Draw] [10 Shapes] [Palette Lock]    [x] Blind Mode             |
|  Presets: [Penguin on Bike] [Retro Rocket] [Campfire Night] [Synthwave Sea] |
|  Prompt: "Draw a penguin riding a bicycle under a rainbow"       [ Duel! ]  |
|  Active Rules: 8-30 shapes | >= 5 colors | viewBox 400x400                  |
+------------------------------------+----------------------------------------+
|           MODEL A (Hidden)         |           MODEL B (Hidden)             |
|  +------------------------------+  |  +----------------------------------+  |
|  |                              |  |  |                                  |  |
|  |         (400 x 400)          |  |  |            (400 x 400)           |  |
|  |    Live SVG Canvas Stream    |  |  |       Live SVG Canvas Stream     |  |
|  |                              |  |  |                                  |  |
|  +------------------------------+  |  +----------------------------------+  |
|  Layer Scrub: [====o====] 14/14    |  [Attempt 1 (Failed)] [Attempt 2 (OK)] |
|  [PASS Attempt 1] (metrics hidden) |  [RECOVERED Attempt 2] (metrics hidden)|
|  > All schema & rules passed       |  > Attempt 1 failed: shapes[4].r <= 0  |
|  [Inspect JSON]   [Export SVG]     |  [Inspect JSON]       [Export SVG]     |
|           [ Vote Model A ]         |            [ Vote Model B ]            |
+------------------------------------+----------------------------------------+
```

### 2.2 Game Modes & Controls
1. **Free Draw:** User enters any prompt (or clicks one of **4 preset prompt pills**) under default global constraints (`3..40` shapes, valid schema and geometry).
2. **10 Shapes Only:** Enforces `3 <= shapes.length <= 10`. Forces minimalist, iconic compositions and stress-tests shape-count compliance.
3. **Palette Lock:** Restricts all shape `fill`/`stroke` and `background` hex colors to a curated 4- or 5-color palette (e.g., *Bauhaus*, *Neon Synthwave*, *Mono Ink*). Dramatically improves visual cohesion and naturally triggers real Attempt-1 → Attempt-2 self-healing when a model emits an off-palette hex code.
4. **Blind Mode (Combinable Toggle, Default ON):** Applies to *any* mode above. Randomizes left/right placement and hides **both** model names **and** live timing/token/cost metrics (which can otherwise reveal which API responded faster) until the user votes (`Model A`, `Model B`, or `Tie`). Votes persist in `localStorage`.

### 2.3 Live Validation, Retry Diff & Replay Controls
Displayed directly beneath each canvas to make the validation-and-retry loop the centerpiece of the demo:
- **Status pill:** `Streaming...`, `Attempt 1 Valid`, `Attempt 1 Failed → Retrying...`, `Recovered on Attempt 2`, `Failed (2/2)`, or `Provider Error`.
- **Visual Attempt-1 ↔ Attempt-2 Diff Toggle:** When a retry occurs, retain `attempt1PreviewShapes` instead of discarding them. Users can toggle between `[Attempt 1 (Failed)]` (with offending shapes outlined in red) and `[Attempt 2 (Healed)]` right on the canvas.
- **Layer Replay Scrubber:** Post-completion `1..N` slider (`shapes.slice(0, step)`) to scrub through how each model layered the scene back-to-front.
- **Expandable JSON & Error Inspector:** Shows the exact validation errors passed into Attempt 2, raw JSON output, and hover-to-highlight linking between JSON shape entries and SVG elements.
- **SVG Export:** One-click `.svg` download with XML-escaped `title` and `label` metadata.
- **Preflight Banner:** Calls `GET /api/health` on load to confirm `GEMINI_API_KEY` and `ANTHROPIC_API_KEY` are configured on the server; shows clear `.env` setup instructions if either is missing.

---

## 3. Architecture & Tech Stack

### 3.1 Stack
- **Frontend:** React 19 + TypeScript + Vite + Tailwind CSS.
- **Renderer:** Inline `<svg viewBox="0 0 400 400">` with CSS pop-in transitions per streamed shape and automatic viewport clipping.
- **Backend Proxy:** Lightweight Node.js + TypeScript server (Express or Hono).
  - Keeps `GEMINI_API_KEY` and `ANTHROPIC_API_KEY` server-side (never exposed in the browser) and avoids browser CORS restrictions on Anthropic's API.
  - Shares the exact same **Zod** schema, validator, and task config (`shared/`) across server, frontend, and CLI benchmark runner.
- **Persistence:** Local JSONL files in `benchmarks/results/` for benchmark runs; `localStorage` for interactive Arena blind votes.

### 3.2 Provider Abstraction & Pinned Settings
Both cloud providers implement one streaming interface:

```ts
export interface ModelConfig {
  id: string;              // "gemini-3.8-flash" | "claude-haiku"
  provider: "gemini" | "anthropic";
  modelName: string;       // configured via .env
  displayName: string;
  inputCostPer1M: number;  // USD per 1M input tokens (configured via .env)
  outputCostPer1M: number; // USD per 1M output tokens (includes thinking tokens)
}

export interface StreamChunk {
  textDelta: string;
  finishReason?: "stop" | "length" | "safety" | "error";
  usage?: {
    promptTokens: number | null;
    completionTokens: number | null;
    thinkingTokens?: number | null;
  };
}

export interface LLMProvider {
  stream(messages: ChatMessage[], options: {
    model: string;
    temperature: number;
    maxOutputTokens: number;
    signal?: AbortSignal;
  }): AsyncGenerator<StreamChunk>;
}
```

**Pinned baseline generation settings (recorded in every benchmark result):**
- **Symmetric JSON generation (`jsonMode: "prompt"` on both providers):** Neither provider uses server-side grammar/schema enforcement in the baseline run, ensuring a strictly apples-to-apples comparison where raw JSON formatting, Zod schema compliance, and the 1-retry recovery loop are tested identically on both models. *(Optional env flag `GEMINI_JSON_MODE=true` allows toggling `responseMimeType: "application/json"` for side experiments.)*
- **Gemini 3.8 Flash (`@google/genai`):**
  - `model`: `process.env.GEMINI_MODEL` (default `gemini-3.8-flash`).
  - `thinkingConfig: { thinkingLevel: "LOW" }` — keeps time-to-first-shape fast and thinking-token overhead low (`MINIMAL` is not supported on Gemini 3.8 Flash; `MEDIUM` is the default).
  - `temperature: 0.2`, `maxOutputTokens: 4096`.
  - Captures `usageMetadata` (`promptTokenCount`, `candidatesTokenCount`, `thoughtsTokenCount`) on the final stream chunk; thinking tokens are billed at the output token rate and included in cost totals.
- **Claude Haiku (`@anthropic-ai/sdk`):**
  - `model`: `process.env.CLAUDE_MODEL` (default `claude-haiku-5-5`, configurable to `claude-haiku-4-5` depending on account availability).
  - `client.messages.stream({ model, system, messages, temperature: 0.2, max_tokens: 4096 })`.
  - Captures `input_tokens` and `output_tokens` from `await stream.finalMessage()` and respects `AbortSignal`.
- **Pricing configuration (`.env`):** Rates are configurable so the benchmark stays accurate as pricing changes. Reference rates to verify against your account billing:
  - Gemini 3.8 Flash: `$0.75 / $3.75` per 1M input/output tokens (introductory rate through Dec 31, 2026; `$1.50 / $7.50` standard thereafter; `$0.00` actual spend if running on AI Studio free tier, logged alongside list-price equivalent).
  - Claude Haiku: `~$1.00 / $5.00` per 1M input/output tokens (verify exact rate for your chosen Haiku snapshot).

*(Deferred for v1: optional local Ollama / 3rd provider adapter, PNG raster export, browser-triggered benchmark execution.)*

---

## 4. Drawing JSON Schema & Streaming Protocol

### 4.1 Canonical Output Schema
Every model reply must be a single JSON object matching `DrawingSchema` (validated via Zod). Prompt instructions ask models to emit `title`, then `background`, then `shapes` so background color renders early.

```json
{
  "title": "Penguin Riding a Bicycle Under a Rainbow",
  "background": "#E6F4FF",
  "shapes": [
    {
      "type": "curve",
      "start": [40, 140],
      "cp1": [200, 10],
      "end": [360, 140],
      "stroke": "#FF3B30",
      "strokeWidth": 10,
      "opacity": 0.9,
      "label": "rainbow_red"
    },
    {
      "type": "ellipse",
      "cx": 200,
      "cy": 210,
      "rx": 35,
      "ry": 52,
      "fill": "#1F2937",
      "label": "penguin_body"
    },
    {
      "type": "circle",
      "cx": 145,
      "cy": 315,
      "r": 34,
      "stroke": "#111827",
      "strokeWidth": 5,
      "label": "rear_wheel"
    }
  ]
}
```

### 4.2 Supported Shape Primitives & SVG Defaults
Shared optional style fields on all shapes:
- `fill?: HexColor | "none"` — hex format `^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$`. **Renderer default when omitted: `"none"`** (critical: prevents SVG `<path>`/`<circle>` from defaulting to solid black `#000000`).
- `stroke?: HexColor | "none"` — **renderer default when omitted: `"none"`**.
- `strokeWidth?: number` — `0 <= strokeWidth <= 40` (default `2` when `stroke` is a hex color; `0` is explicitly allowed and treated as no visible stroke).
- `opacity?: number` — `0.05 <= opacity <= 1` (default `1`).
- `rotation?: number` — degrees (`-360 <= rotation <= 360`), optional on `ellipse` and `rect`. Always pivots around the **shape's center**: `(cx, cy)` for `ellipse`, `(x + width / 2, y + height / 2)` for `rect`.
- `label?: string` — optional short name (max 32 chars) for hover inspection; XML-escaped on SVG export.
- **Unknown keys:** Stripped by Zod with a logged warning (does not fail an otherwise valid drawing).

Discriminated union by `type` (7 primitives):
1. **`circle`**: `cx`, `cy`, `r` (`0 < r <= 400`)
2. **`ellipse`**: `cx`, `cy`, `rx`, `ry`, `rotation?` (`0 < rx <= 400`, `0 < ry <= 400`)
3. **`rect`**: `x`, `y`, `width`, `height`, `rx?`, `rotation?` (`width > 0`, `height > 0`, `rx >= 0`)
4. **`triangle`**: `points: [[x1, y1], [x2, y2], [x3, y3]]` (3 `[x, y]` pairs)
5. **`line`**: `x1`, `y1`, `x2`, `y2` (requires visible `stroke` with `strokeWidth > 0`)
6. **`curve`**: `start: [x, y]`, `cp1: [x, y]`, `end: [x, y]` (quadratic Bezier; requires visible `stroke` with `strokeWidth > 0`)
7. **`polygon`**: `points: [number, number][]` (3 to 20 `[x, y]` pairs)

### 4.3 Streaming Transport & Incremental Shape Extraction
To stream live shapes while keeping the raw reply a single valid JSON document:

1. **Transport (`POST /api/draw/stream`):** The frontend opens **one independent `fetch` + `ReadableStream` request per model** (browser `EventSource` does not support `POST`, and independent requests decouple the two providers' lifecycles and error states). Each request carries a `duelId` and `AbortController`; disconnecting cancels upstream generation immediately, and stale events from superseded duels are ignored.
2. **Incremental extractor (`shared/incremental-parser.ts`):**
   - Uses streaming UTF-8 decoding and scans the accumulating buffer with proper JSON string/escape tracking and object/array nesting depth.
   - Matches `"shapes"` **only at root object depth (`depth === 1`)** outside string literals (so `"title": "10 shapes"` cannot corrupt parsing).
   - Extracts `"background"` whenever it appears (even if emitted after `"shapes"`).
   - Emits a provisional `shape_preview` event each time a top-level `{ ... }` closes inside `"shapes"`. Invalid preview shapes are skipped during live preview.
3. **Final reconciliation:** Streamed previews are strictly **provisional**. Once the stream closes, the backend runs full three-stage validation on the complete raw text and emits `attempt_complete` with the final validated `drawing` (or validation errors). The canvas replaces provisional previews with the validated drawing on success.

### 4.4 SSE Event Schema (`POST /api/draw/stream`)
- `attempt_start`: `{ duelId, modelId, attempt: 1 | 2, startedAt }`
- `token`: `{ duelId, modelId, attempt, delta }`
- `background`: `{ duelId, modelId, attempt, color }`
- `shape_preview`: `{ duelId, modelId, attempt, index, shape }`
- `attempt_complete`: `{ duelId, modelId, attempt, status: "valid" | "validation_failed", willRetry: boolean, drawing?, previewShapes?, errors?, metrics }`
- `provider_error`: `{ duelId, modelId, attempt, category: "timeout" | "rate_limit" | "safety" | "network", message }`

---

## 5. Three-Stage Validation, Failure Taxonomy & Single-Retry Loop

Every completed reply passes through three sequential stages so metrics separate syntax, schema, and task-rule failures cleanly.

### 5.1 Validation Stages
- **Stage 1 — Raw JSON Syntax (`strictJsonValid`):**
  - Run `JSON.parse(rawText.trim())` directly with **no** markdown fence stripping.
  - A reply wrapped in `` ```json ... ``` `` or truncated mid-object fails Stage 1 and triggers the single retry.
- **Stage 2 — Schema Compliance (`schemaValid`):**
  - Validate against `DrawingSchema` (Zod): required `title` and `shapes`, valid discriminated `type`, finite numbers, valid hex colors or `"none"`, positive dimensions, `0 <= strokeWidth <= 40`.
- **Stage 3 — Semantic & Task Constraints (`constraintsValid`):**
  1. **Visibility:** Every shape must have either a hex `fill` or a hex `stroke` with `strokeWidth > 0`. Open `line` and `curve` shapes must have a visible `stroke`.
  2. **Non-degenerate geometry:** `line` length `>= 2px`; `triangle`/`polygon` shoelace area `>= 4px²`; `curve` cannot have `start`, `cp1`, and `end` all identical.
  3. **Canvas bounds (calibrated for real compositions):**
     - **Default:** Anchor coordinates (`cx`, `cy`, `x`, `y`, vertices, curve points) must lie within `[-100, 500]`, and each shape's bounding box must intersect `[0, 400] × [0, 400]` by at least `4 × 4` px (allowing natural horizon hills, corner suns, and full-bleed backgrounds that `<svg viewBox>` clips cleanly).
     - **Strict bounds (`strictBounds: true`, e.g., `T09`):** Every shape's bounding box must fit inside `[-10, 410]` (10px stroke tolerance).
  4. **Shape count:** `minShapes <= shapes.length <= maxShapes` (global defaults: `minShapes = 3`, `maxShapes = 40`; overridden per mode/task, e.g., `10 Shapes Only` sets `3..10`).
  5. **Distinct colors (task-configurable):** Normalize `#RGB` → uppercase `#RRGGBB` across all shape `fill`/`stroke` hex colors (excluding `"none"` and excluding `background`). Check `distinctColors.size >= minDistinctColors`.
  6. **Palette Lock (mode/task-configurable):** Every hex color used in `background` and all shapes' `fill`/`stroke` must belong to the normalized allowed palette set.
  7. **Required primitive types (task-configurable):** e.g., `T11` requires at least one `curve` or `polygon`.
  - *(Diagnostic only, non-failing: non-background canvas coverage %, excluding shapes whose bounding box covers `>= 80%` of the canvas.)*

### 5.2 Failure Taxonomy & Single-Retry Policy (`maxRetries = 1`)
```text
Attempt 1 (System Prompt + Task Prompt)
   │
   ├── Provider/Transport Error (timeout / 429 / safety / network)
   │      └── Emit `provider_error` (do NOT consume validation retry;
   │          in CLI benchmark, apply 429 backoff and record separately)
   │
   └── Completed Stream ──> Validate (Stage 1 -> Stage 2 -> Stage 3)
          ├── PASS ──> Done (`outcome = "pass_attempt_1"`)
          └── FAIL ──> Emit `attempt_complete` (`willRetry: true`, errors, attempt1PreviewShapes)
                         │
                         ▼
                 Attempt 2 (Original Prompt + Capped Failed Reply + Formatted Errors)
                         │
                         ▼
                 Validate (Stage 1 -> Stage 2 -> Stage 3)
                    ├── PASS ──> Done (`outcome = "pass_attempt_2"`)
                    └── FAIL ──> Done (`outcome = "failed"`, retain both attempts)
```

- **Timeouts:** First-token timeout `15s`, per-attempt total timeout `60s`.
- **Output truncation:** If `finishReason === "length"` and JSON parsing fails, classify as a retryable validation failure with the targeted error: `"Your JSON was truncated at the token limit. Return fewer shapes so the complete JSON fits."`
- **Retry prompt hygiene:** Cap echoed Attempt-1 output at `4,000` characters and list up to 8 concrete validation errors with exact paths (e.g., `shapes[3].r: Expected > 0, received -12`; `constraints.palette: Color #34D399 is not in allowed palette [#0F172A, #F43F5E, #F59E0B, #FEF3C7]`).
- **Hard cap:** Never exceed 2 total validation attempts.

---

## 6. Prompting Strategy

- **Single source of truth for constraints:** Prompt constraint bullets are **auto-generated** from the active `TaskConstraints` object in `shared/tasks.ts` so prompts and validators can never drift out of sync.
- **System prompt (shared across both models):**
  - Defines the `400 × 400` coordinate space, exact `DrawingSchema`, key ordering (`title` → `background` → `shapes`), back-to-front layering guidance, and explicit prohibition of markdown fences/comments/prose.
  - Includes **one compact 4-shape few-shot example** (sun + horizon hill + cloud) using valid schema defaults.

---

## 7. Baseline Task Set & Evaluation Harness

### 7.1 Baseline Task Suite (`shared/tasks.ts` — Single Source of Truth)
12 tasks spanning simple objects, strict shape limits, multi-object scenes, precision geometry, curves, and Palette Lock:

| ID | Category | Prompt | Auto-Generated Constraints |
| --- | --- | --- | --- |
| `T01` | Simple Object | A smiling sun in a blue sky | `5..12` shapes, `>= 2` colors |
| `T02` | Simple Object | A red house with a brown roof, door, and two windows | `6..15` shapes, `>= 3` colors |
| `T03` | Simple Object | A sailboat on wavy ocean water | `6..18` shapes, `>= 3` colors |
| `T04` | 10 Shapes Only | A recognizable cat face using at most 10 shapes | `4..10` shapes, `>= 2` colors |
| `T05` | 10 Shapes Only | A rocket blasting off using at most 10 shapes | `5..10` shapes, `>= 3` colors |
| `T06` | Multi-Object Scene | A penguin riding a bicycle under a rainbow | `8..30` shapes, `>= 5` colors |
| `T07` | Multi-Object Scene | A campfire under a starry night sky with pine trees | `8..30` shapes, `>= 4` colors |
| `T08` | Multi-Object Scene | A robot watering a potted flower | `8..30` shapes, `>= 4` colors |
| `T09` | Geometric Precision | A traffic light with red, yellow, and green lights centered on a pole | `5..12` shapes, `>= 4` colors, `strictBounds: true` |
| `T10` | Geometric Precision | An analog clock showing 3:00 with a face, frame, and two hands | `5..20` shapes, `>= 3` colors |
| `T11` | Curves & Polygons | A butterfly with symmetrical wings and antennae | `6..20` shapes, `>= 3` colors, requires `curve` or `polygon` |
| `T12` | Palette Lock | A coastal lighthouse at sunset | `6..22` shapes, palette: `["#0F172A", "#F43F5E", "#F59E0B", "#FEF3C7"]` |

### 7.2 Execution Rules & JSONL Record Schema
The CLI runner (`npm run benchmark -- [--runs 1]`) executes both models sequentially with polite pacing and exponential backoff on HTTP `429` / `529` responses:
- Transport errors (`429`, `529`, timeouts, network errors) are logged separately and excluded from the valid-JSON denominator.
- Default is `1` run per task (12 runs/model); `--runs N` supports multi-run variance checks.

Each run writes a metadata header + per-task JSONL records to `benchmarks/results/<timestamp>.jsonl`:
- **Run metadata:** `runId`, `promptVersion`, `jsonMode`, `temperature`, `maxOutputTokens`, exact model IDs (e.g., `gemini-3.8-flash`, `claude-haiku-5-5`), Gemini `thinkingLevel`, and configured pricing rates.
- **Per-task record:** `taskId`, `modelId`, `runIndex`, `providerError?`, `attempts: [{ attempt, rawOutput, finishReason, strictJsonValid, schemaValid, constraintsValid, errors, ttfsMs, latencyMs, promptTokens, completionTokens, thinkingTokens }]`, `finalDrawing` (validated JSON, needed for the visual gallery), `finalOutcome` (`pass_attempt_1` | `pass_attempt_2` | `failed` | `provider_error`), `totalLatencyMs`, `totalTokens`, `estimatedCostUsd`.
- Missing token counts from a provider are stored as `null` (unknown), never silently coerced to `0`.

### 7.3 Metric Definitions & Generated Markdown Table
Automated metrics measure **compliance**, not art quality. The report makes this distinction explicit:

- **Validated Task Success:** Tasks passing all 3 stages within `<= 2` attempts / completed tasks (excluding `provider_error`).
- **Raw JSON Rate (Attempt 1 / Final):** Strictly parseable JSON replies / completed tasks.
- **Schema-Valid Rate (Attempt 1 / Final):** Replies passing Stage 1 + Stage 2 / completed tasks.
- **Retry Recovery:** `pass_attempt_2 / validation_retries_initiated`.
- **Avg TTFS (ms):** Server-side Attempt-1 time from request start to first valid `shape_preview` emitted.
- **Median / Max Latency (ms):** Across total per-task wall time including retries (median + max is honest for `n = 12`, instead of noisy P95).
- **Cost & Tokens:** Calculated across both attempts from recorded `promptTokens` + (`completionTokens` + `thinkingTokens`), alongside total tokens and tokens/sec.
- **Blind Visual Quality Score (separate manual column):** Scored blind in the read-only Benchmark gallery on a simple `0 / 1 / 2` scale (`0` = unrecognizable, `1` = recognizable but missing details, `2` = recognizable & accurate) and kept separate from automated compliance.

| Model | Validated Task Success | Raw JSON (A1 / Final) | Schema-Valid (A1 / Final) | Retry Recovery | Avg TTFS (ms) | Median / Max Latency (ms) | Total Cost (Tokens, tok/s) | Blind Visual Avg (0–2) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Gemini 3.8 Flash (`gemini-3.8-flash`) | `__/12 (__%)` | `__% / __%` | `__% / __%` | `__/__` | `__` | `__ / __` | `$0.0___` (`__k` tok, `__` t/s) | `__/2.0` |
| Claude Haiku (`<haiku-model-id>`) | `__/12 (__%)` | `__% / __%` | `__% / __%` | `__/__` | `__` | `__ / __` | `$0.0___` (`__k` tok, `__` t/s) | `__/2.0` |

### 7.4 Read-Only Benchmark UI Tab
- Loads saved JSONL runs from `benchmarks/results/` (one real baseline run is committed so the gallery works out-of-the-box).
- Displays the summary metrics table, a 12-row side-by-side SVG thumbnail gallery with attempt/retry badges, an inline blind `0 / 1 / 2` scoring toggle, and one-click Markdown table copy.

---

## 8. Project Structure

```text
doodle-duel/
├── SPEC.md
├── package.json                  # Scripts: dev, build, test, benchmark
├── .env.example                  # GEMINI_API_KEY, ANTHROPIC_API_KEY, model IDs, token rates
├── shared/
│   ├── schema.ts                 # Zod DrawingSchema, normalized hex helpers & TS types
│   ├── validator.ts              # 3-stage validator (JSON, Zod, geometry/constraints)
│   ├── incremental-parser.ts     # Depth-aware streaming JSON shape extractor
│   └── tasks.ts                  # Single source of truth: 12 tasks + palettes + prompt bullets
├── server/
│   ├── index.ts                  # Express/Hono server (GET /api/health, POST /api/draw/stream, GET /api/benchmarks)
│   ├── providers/
│   │   ├── types.ts
│   │   ├── gemini.ts             # Gemini 3.8 Flash streaming adapter (@google/genai)
│   │   └── anthropic.ts          # Claude Haiku streaming adapter (@anthropic-ai/sdk)
│   ├── prompts.ts                # System, auto-constraint task, and 1-retry prompt builders
│   └── draw-runner.ts            # Streaming + 3-stage validation + 1-retry orchestration
├── web/
│   ├── index.html
│   └── src/
│       ├── App.tsx
│       ├── components/
│       │   ├── Arena.tsx         # Dual-canvas duel, mode/palette/blind controls, voting
│       │   ├── SvgCanvas.tsx     # 400x400 SVG renderer, pop-in, scrubber, hover inspect
│       │   ├── InspectorStrip.tsx# Validation status, Attempt 1<->2 diff toggle, JSON drawer
│       │   └── BenchmarkView.tsx # Read-only metrics table, 12-task gallery, 0/1/2 scorer
│       └── hooks/
│           └── useDrawStream.ts  # Per-model fetch ReadableStream + AbortController hook
├── benchmarks/
│   ├── run.ts                    # Sequential CLI baseline runner -> JSONL + Markdown table
│   └── results/                  # Saved benchmark JSONL logs + committed baseline snapshot
└── tests/
    ├── validator.test.ts         # Schema, defaults, bounds, palette lock, non-degenerate checks
    ├── incremental-parser.test.ts# Property test: arbitrary chunk splits, escaped strings, key order
    └── draw-runner.test.ts       # Mocked streams: pass A1, retry recovery, 2-attempt cap, 429/timeout
```

---

## 9. Pre-Implementation Checks & Phased Build Plan

### Pre-Phase-2 Smoke Checks
1. Run a 1-call streaming smoke test on **`gemini-3.8-flash`** (`@google/genai`, `thinkingConfig: { thinkingLevel: "LOW" }`) with `T06` to confirm progressive chunk streaming, valid raw JSON, and `usageMetadata` (including `thoughtsTokenCount`) on the final chunk.
2. Run a 1-call streaming smoke test on **Claude Haiku** (`@anthropic-ai/sdk`, `CLAUDE_MODEL`) with `T06` to confirm the exact model ID available on your Anthropic key, progressive chunk streaming, and `finalMessage().usage` token counts.

### Phase 1 — Core Schema, Validator & Incremental Parser
- Implement `shared/schema.ts`, `shared/validator.ts`, `shared/incremental-parser.ts`, and `shared/tasks.ts`.
- Write unit tests covering SVG defaults, `strokeWidth: 0`, relaxed/strict bounds, Palette Lock, and a property test verifying arbitrary 1-char / random chunk splits always yield the exact same shapes as `JSON.parse(full).shapes`.

### Phase 2 — Providers, Retry Orchestrator & API Server
- Implement Gemini 3.8 Flash and Claude Haiku streaming adapters, `GET /api/health`, and `POST /api/draw/stream`.
- Build `draw-runner.ts` with the strict 1-retry cap and failure taxonomy; test valid Attempt 1, malformed-JSON retry recovery, truncation retry, 2-attempt termination, and `429`/timeout isolation.

### Phase 3 — Live Dual-Canvas Frontend
- Build `SvgCanvas`, `Arena`, and `InspectorStrip` with live streaming pop-in, Attempt-1 ↔ Attempt-2 diff toggle, shape replay scrubber, hover-to-highlight JSON drawer, SVG export, and Blind Mode toggle.
- Wire up Free Draw, 10 Shapes Only, Palette Lock, and 4 preset prompt pills.

### Phase 4 — Baseline Benchmark Suite & Gallery
- Run `npm run benchmark` sequentially across all 12 tasks on Gemini 3.8 Flash and Claude Haiku, commit the baseline JSONL snapshot, and populate `BenchmarkView`.
- Perform a quick blind `0 / 1 / 2` visual scoring pass in the gallery and export the final Markdown table to `README.md`.

---

## 10. Acceptance Checklist
- [ ] App runs locally with one command (`npm run dev`), checks API key health on startup, and connects to both Gemini 3.8 Flash and Claude Haiku.
- [ ] Shapes appear live on both canvases via independent streams while tokens are still arriving, and reconcile against the validated drawing on completion.
- [ ] Every reply passes through 3-stage validation (Raw JSON → Zod Schema → Semantic/Task Constraints); failures show exact errors in the UI, keep Attempt 1 inspectable, and retry **exactly once** with those errors.
- [ ] Free Draw, 10 Shapes Only, Palette Lock, and combinable Blind Mode all work end-to-end.
- [ ] Unit tests pass for validator, incremental parser (arbitrary chunking), and single-retry runner (including provider error isolation).
- [ ] 12-task baseline benchmark has been executed on Gemini 3.8 Flash and Claude Haiku with recorded validated success, raw/schema-valid JSON rates, retry recovery, latency, and API cost in a Markdown table.
