# AGENTS.md — Doodle Duel

Guidance for coding agents working in this repository. For full product and protocol requirements, see `SPEC.md`.

## Project Layout

- `shared/` — Browser- and Node-safe TypeScript shared by server, frontend, CLI, and tests:
  - `models.ts`: Single source of truth for the 4-model roster (`gemini-3.8-flash`, `gemini-4-hydrogen`, `claude-haiku`, `claude-sonnet-5-5`), per-model defaults, and `pickRandomDistinctPair`.
  - `schema.ts`: Zod `DrawingSchema`, 7 shape primitives, canvas/bounds constants, hex color helpers, and `resolveShapeStyle`.
  - `tasks.ts`: Single source of truth for the 12 baseline tasks (`T01`–`T12`), 4 presets, 4 Palette Lock palettes, mode constraint resolution, and auto-generated prompt constraint bullets.
  - `validator.ts`: Three-stage validator (Stage 1 strict JSON → Stage 2 Zod schema → Stage 3 semantic/geometry/task constraints).
  - `incremental-parser.ts`: Depth-aware streaming JSON extractor for live `background` and `shape_preview` events.
  - `benchmark.ts`: Benchmark JSONL types/parser, metric aggregation, and Markdown table formatter.
- `server/` — Hono 5 API proxy (`index.ts`), prompt builders (`prompts.ts`), streaming/retry orchestrator (`draw-runner.ts`), and provider adapters (`providers/types.ts`, `gemini.ts`, `anthropic.ts`).
- `web/` — React 19 + Vite 8 + Tailwind CSS 4 frontend (`App.tsx`, `components/Arena.tsx`, `SvgCanvas.tsx`, `InspectorStrip.tsx`, `BenchmarkView.tsx`, `hooks/useDrawStream.ts`, `utils/svg-export.ts`).
- `benchmarks/` — Sequential CLI baseline runner (`run.ts`) and committed JSONL run logs (`results/`).
- `tests/` — Vitest unit tests (`*.test.ts`).

## Commands & Validation

- `npm run dev` — Starts Hono API (`PORT`, default `3001`) and Vite dev server (`5173`) concurrently.
- `npm run typecheck` — `tsc --noEmit` across the entire repo.
- `npm run build` — `tsc --noEmit && vite build` (outputs `dist/web/`).
- `npm test` — Runs all Vitest suites (`vitest run`).
- `npm run benchmark -- [--runs 1] [--tasks T01,T06] [--models all|gemini-3.8-flash,gemini-4-hydrogen,claude-haiku,claude-sonnet-5-5] [--delay-ms 1200]` — Runs the sequential baseline suite and writes `benchmarks/results/<timestamp>.jsonl`.

Run `npm run typecheck && npm run build && npm test` after code changes.

## Key Invariants & Verified Gotchas

### Validation & Schema (`shared/`)
- **Strict Stage 1 JSON:** Never strip markdown fences before `JSON.parse` in `validateDrawingResponse`; fenced output must fail Stage 1 and trigger Attempt 2.
- **SVG defaults:** Omitted `fill`/`stroke` default to `"none"`; `strokeWidth` defaults to `2` when `stroke` is hex, and `0` means no visible stroke. Renderers (`SvgCanvas.tsx`, `svg-export.ts`) must emit `stroke="none"` whenever `!hasVisibleStroke` so SVG does not fall back to a 1px stroke.
- **Bounds & small shapes:** Keep bounds constants (`CANVAS_SIZE`, `ANCHOR_MIN`/`MAX`, `STRICT_MIN`/`MAX`) in `shared/schema.ts` only so `tasks.ts` and `validator.ts` cannot drift. Closed-shape canvas intersection scales down to `min(4, bboxDim)` so small on-canvas shapes (stars, thin clock hands) pass.
- **Server-side constraints:** Always resolve task constraints server-side from `taskId` or `mode`/`paletteId` in `server/index.ts`; never accept arbitrary constraint objects from the client.

### LLM Providers (`server/providers/`)
- **Anthropic (`anthropic.ts`):**
  - Omit `temperature` (Anthropic rejects `temperature` with HTTP 400 on `claude-haiku-5-5` and `claude-haiku-4-5`).
  - Always initialize `new Anthropic({ apiKey, maxRetries: 0 })` so hidden SDK retries do not mask 429s, drop `Retry-After`, or trigger false first-token timeouts.
  - Check `Anthropic.APIConnectionTimeoutError` before generic `Anthropic.APIError`.
  - `usage.output_tokens` **already includes** `output_tokens_details.thinking_tokens` (`thinkingTokensIncludedInOutput: true`) — never double-count thinking tokens in cost or `tok/s`.
- **Gemini (`gemini.ts`):**
  - Uses `ThinkingLevel.LOW` and `temperature: 0.2`.
  - `candidatesTokenCount` **excludes** `thoughtsTokenCount` (`thinkingTokensIncludedInOutput: false`) — billable output tokens equal `candidatesTokenCount + (thoughtsTokenCount ?? 0)`.
  - Check `chunk.promptFeedback?.blockReason` and classify as `safety` so prompt-level blocks do not consume validation retries.

### Streaming, Retries & Benchmarks (`server/`, `benchmarks/`)
- **Hard 2-attempt cap:** `MAX_VALIDATION_ATTEMPTS = 2` (at most 1 validation retry). Provider/transport errors (`rate_limit`, `timeout`, `safety`, `network`, explicit `"error"` finish) must emit `provider_error` without consuming a validation retry.
- **CLI backoff safety:** In `benchmarks/run.ts`, only apply `rate_limit` backoff retries when `result.attempts.length === 0` so a 429 on Attempt 2 never restarts Attempt 1.
- **Thinking liveness:** Both adapters yield empty-text chunks (`{ textDelta: "" }`) on thinking/upstream events so `draw-runner.ts` clears the `15s` first-token timer during long thinking bursts while keeping the `60s` attempt-total timeout.
- **SSE transport:** `POST /api/draw/stream` intentionally uses a push-based `ReadableStream` wired to both `reader.cancel()` and `c.req.raw.signal` (do not swap back to Hono's `TransformStream`-based `streamSSE`, whose pending `pull()` delays `cancel()` while an upstream provider is silent). Do not forward the incremental parser's internal `title` event over SSE.
- **Benchmark metrics:** Exclude `provider_error` and `aborted` records from compliance denominators. Store missing provider token counts as `null` (never coerce to `0`).

### Frontend & Blind Mode (`web/`)
- **Blind Mode integrity:** When Blind Mode is active and unrevealed, hide model names, sublabels, timing/token/cost metrics, export filenames, and raw `providerError.message` strings. In `BenchmarkView`, keep `0/1/2` visual scoring buttons disabled unless Blind Scoring Mode is enabled.
- **SVG streaming animation:** Keep `.shape-pop-in` opacity-only (`from { opacity: 0 }`, no `transform`, no `both` fill-mode) inside `@media (prefers-reduced-motion: no-preference)` so SVG `rotation` and `opacity` attributes are never overridden while streaming.
- **SVG export:** Always XML-escape `title` and shape `label` via `escapeXml`.

## Code Style & Repo Rules

- Use extensionless relative imports for `.ts`/`.tsx` modules (`moduleResolution: "Bundler"`).
- Manage dependencies via `npm` (`package.json` + `package-lock.json`), not by hand-editing lockfiles.
- Never read, log, or commit `.env` or API keys; keep all provider credentials server-side.
- Do not add AI attribution to commit messages or PR descriptions.
