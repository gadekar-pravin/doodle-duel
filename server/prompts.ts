import { CANVAS_SIZE } from "../shared/schema";
import { formatConstraintBullets, type TaskConstraints } from "../shared/tasks";
import {
  formatValidationErrorsForPrompt,
  type ValidationError,
} from "../shared/validator";
import type { ChatMessage } from "./providers/types";

export const PROMPT_VERSION = "v1";
export const MAX_RETRY_ECHO_CHARS = 4000;
export const MAX_RETRY_ERRORS = 8;

const FEW_SHOT_EXAMPLE = JSON.stringify({
  title: "Sunny Hill",
  background: "#E0F2FE",
  shapes: [
    {
      type: "circle",
      cx: 320,
      cy: 80,
      r: 36,
      fill: "#FACC15",
      label: "sun",
    },
    {
      type: "ellipse",
      cx: 200,
      cy: 380,
      rx: 260,
      ry: 90,
      fill: "#22C55E",
      label: "hill",
    },
    {
      type: "ellipse",
      cx: 120,
      cy: 100,
      rx: 45,
      ry: 22,
      fill: "#FFFFFF",
      label: "cloud",
    },
    {
      type: "curve",
      start: [70, 150],
      cp1: [100, 130],
      end: [130, 150],
      stroke: "#0284C7",
      strokeWidth: 3,
      label: "bird",
    },
  ],
});

export function buildSystemPrompt(): string {
  return [
    `You are a vector drawing assistant that outputs ONLY a single valid JSON object matching the Doodle Duel DrawingSchema.`,
    `Do NOT wrap your response in markdown code fences (\`\`\`json), backticks, comments, or prose. Return raw JSON only.`,
    ``,
    `Coordinate space: ${CANVAS_SIZE}x${CANVAS_SIZE} SVG canvas with (0,0) at top-left and (${CANVAS_SIZE},${CANVAS_SIZE}) at bottom-right.`,
    `Emit root keys in this exact order: "title", "background", "shapes".`,
    `Layer shapes back-to-front (sky/ground/back elements first, main subject next, foreground details last).`,
    ``,
    `Schema:`,
    `- "title": non-empty string`,
    `- "background": hex color ("#RGB" or "#RRGGBB")`,
    `- "shapes": array of shape objects. Shared optional style fields on every shape:`,
    `  - "fill": hex color or "none" (omitted defaults to "none")`,
    `  - "stroke": hex color or "none" (omitted defaults to "none")`,
    `  - "strokeWidth": number in [0, 40] (defaults to 2 when stroke is a hex color; 0 means no visible stroke)`,
    `  - "opacity": number in [0.05, 1] (defaults to 1)`,
    `  - "label": optional short string (max 32 chars)`,
    ``,
    `Supported shape primitives (discriminated by "type"):`,
    `1. "circle": { "type": "circle", "cx", "cy", "r" (0 < r <= 400) }`,
    `2. "ellipse": { "type": "ellipse", "cx", "cy", "rx" (0 < rx <= 400), "ry" (0 < ry <= 400), "rotation"? (-360..360) }`,
    `3. "rect": { "type": "rect", "x", "y", "width" (> 0), "height" (> 0), "rx"? (>= 0), "rotation"? (-360..360) }`,
    `4. "triangle": { "type": "triangle", "points": [[x1,y1],[x2,y2],[x3,y3]] }`,
    `5. "line": { "type": "line", "x1", "y1", "x2", "y2" }`,
    `6. "curve": { "type": "curve", "start": [x,y], "cp1": [x,y], "end": [x,y] } (quadratic Bezier)`,
    `7. "polygon": { "type": "polygon", "points": [[x,y], ...] (3 to 20 points) }`,
    ``,
    `Visibility & geometry rules (enforced automatically):`,
    `- Every closed shape (circle, ellipse, rect, triangle, polygon) MUST have a visible hex "fill" or a visible hex "stroke" with strokeWidth > 0.`,
    `- Every open shape ("line", "curve") MUST have a visible hex "stroke" with strokeWidth > 0.`,
    `- No degenerate geometry: line length >= 2px, triangle/polygon area >= 4px² (avoid self-intersecting bow-ties), curve start/cp1/end cannot all be identical.`,
    ``,
    `Example valid output:`,
    FEW_SHOT_EXAMPLE,
  ].join("\n");
}

export function buildUserTaskPrompt(
  prompt: string,
  constraints: TaskConstraints,
): string {
  const bullets = formatConstraintBullets(constraints);
  return [
    `Draw: ${prompt.trim()}`,
    ``,
    `Active constraints:`,
    ...bullets.map((b) => `- ${b}`),
    ``,
    `Respond with ONLY the single raw JSON object (no markdown fences, no commentary).`,
  ].join("\n");
}

export function buildAttempt1Messages(
  prompt: string,
  constraints: TaskConstraints,
): ChatMessage[] {
  return [
    { role: "system", content: buildSystemPrompt() },
    { role: "user", content: buildUserTaskPrompt(prompt, constraints) },
  ];
}

export function buildAttempt2Messages(
  prompt: string,
  constraints: TaskConstraints,
  failedRawOutput: string,
  errors: readonly ValidationError[],
): ChatMessage[] {
  const cappedOutput =
    failedRawOutput.length > MAX_RETRY_ECHO_CHARS
      ? `${failedRawOutput.slice(0, MAX_RETRY_ECHO_CHARS)}\n...[truncated]`
      : failedRawOutput;

  const formattedErrors = formatValidationErrorsForPrompt(errors, MAX_RETRY_ERRORS);

  return [
    { role: "system", content: buildSystemPrompt() },
    { role: "user", content: buildUserTaskPrompt(prompt, constraints) },
    {
      role: "assistant",
      content: cappedOutput.trim().length > 0 ? cappedOutput : "(empty output)",
    },
    {
      role: "user",
      content: [
        `Your previous JSON failed validation with the following errors:`,
        ...formattedErrors.map((e) => `- ${e}`),
        ``,
        `Fix ALL of these issues and return ONLY a single complete, valid raw JSON object matching the schema and all constraints (no markdown fences, no prose).`,
      ].join("\n"),
    },
  ];
}
