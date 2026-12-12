import { describe, expect, it } from "vitest";
import { normalizeHexColor, resolveShapeStyle, type Drawing } from "../shared/schema";
import {
  BASELINE_TASKS,
  formatConstraintBullets,
  resolveConstraintsForMode,
} from "../shared/tasks";
import {
  computePolygonArea,
  formatValidationErrorsForPrompt,
  getShapeBoundingBox,
  validateDrawingResponse,
} from "../shared/validator";

function makeValidDrawing(overrides: Partial<Drawing> = {}): Drawing {
  return {
    title: "Test Scene",
    background: "#E6F4FF",
    shapes: [
      { type: "circle", cx: 80, cy: 80, r: 30, fill: "#FACC15", label: "sun" },
      { type: "rect", x: 100, y: 200, width: 120, height: 100, fill: "#EF4444", label: "house" },
      {
        type: "triangle",
        points: [
          [90, 200],
          [160, 140],
          [230, 200],
        ],
        fill: "#7C2D12",
        label: "roof",
      },
    ],
    ...overrides,
  };
}

describe("Stage 1: Raw JSON syntax validation", () => {
  it("accepts clean raw JSON", () => {
    const raw = JSON.stringify(makeValidDrawing());
    const result = validateDrawingResponse(raw);
    expect(result.valid).toBe(true);
    expect(result.strictJsonValid).toBe(true);
    expect(result.schemaValid).toBe(true);
    expect(result.constraintsValid).toBe(true);
  });

  it("rejects markdown-fenced JSON without stripping fences", () => {
    const raw = "```json\n" + JSON.stringify(makeValidDrawing()) + "\n```";
    const result = validateDrawingResponse(raw);
    expect(result.valid).toBe(false);
    expect(result.strictJsonValid).toBe(false);
    expect(result.schemaValid).toBe(false);
    expect(result.constraintsValid).toBe(false);
    expect(result.errors[0]?.stage).toBe(1);
  });

  it("emits targeted truncation error when finishReason is length", () => {
    const truncated = '{"title":"Truncated","shapes":[{"type":"circle","cx":100';
    const result = validateDrawingResponse(truncated, { finishReason: "length" });
    expect(result.strictJsonValid).toBe(false);
    expect(result.errors[0]?.message).toContain("truncated at the token limit");
  });
});

describe("Stage 2: Zod schema validation and SVG defaults", () => {
  it("strips unknown keys with warnings without failing validation", () => {
    const rawObj = {
      ...makeValidDrawing(),
      extraRootMeta: "should-strip",
      shapes: [
        { type: "circle", cx: 80, cy: 80, r: 30, fill: "#FACC15", zIndex: 1 },
        { type: "rect", x: 100, y: 200, width: 120, height: 100, fill: "#EF4444" },
        { type: "ellipse", cx: 250, cy: 150, rx: 40, ry: 20, fill: "#38BDF8" },
      ],
    };

    const result = validateDrawingResponse(JSON.stringify(rawObj));
    expect(result.valid).toBe(true);
    expect(result.warnings.length).toBe(2);
    expect(result.warnings.some((w) => w.includes("extraRootMeta"))).toBe(true);
    expect(result.warnings.some((w) => w.includes("zIndex"))).toBe(true);
    expect("extraRootMeta" in (result.drawing as object)).toBe(false);
  });

  it("reports exact shapeIndex for schema errors", () => {
    const raw = JSON.stringify({
      title: "Bad Circle",
      shapes: [
        { type: "circle", cx: 80, cy: 80, r: 30, fill: "#FACC15" },
        { type: "circle", cx: 120, cy: 120, r: -12, fill: "#EF4444" },
        { type: "rect", x: 10, y: 10, width: 50, height: 50, fill: "#38BDF8" },
      ],
    });

    const result = validateDrawingResponse(raw);
    expect(result.strictJsonValid).toBe(true);
    expect(result.schemaValid).toBe(false);
    expect(result.errors[0]?.path).toBe("shapes[1].r");
    expect(result.errors[0]?.shapeIndex).toBe(1);
  });

  it("applies renderer defaults cleanly: fill/stroke default to none, strokeWidth defaults to 2 when stroked", () => {
    const strokedCircle = resolveShapeStyle({
      type: "circle",
      cx: 100,
      cy: 100,
      r: 20,
      stroke: "#111827",
    });
    expect(strokedCircle).toEqual({
      fill: "none",
      stroke: "#111827",
      strokeWidth: 2,
      opacity: 1,
      hasVisibleFill: false,
      hasVisibleStroke: true,
    });

    const zeroWidthCircle = resolveShapeStyle({
      type: "circle",
      cx: 100,
      cy: 100,
      r: 20,
      stroke: "#111827",
      strokeWidth: 0,
    });
    expect(zeroWidthCircle.hasVisibleStroke).toBe(false);
    expect(zeroWidthCircle.strokeWidth).toBe(0);
  });
});

describe("Stage 3: Semantic, geometry, bounds, and task constraints", () => {
  it("rejects invisible shapes including strokeWidth: 0 without fill", () => {
    const drawing = makeValidDrawing({
      shapes: [
        { type: "circle", cx: 80, cy: 80, r: 30, fill: "#FACC15" },
        { type: "circle", cx: 180, cy: 180, r: 30, stroke: "#111827", strokeWidth: 0 },
        { type: "line", x1: 10, y1: 10, x2: 100, y2: 100, fill: "#FF0000" },
      ],
    });

    const result = validateDrawingResponse(JSON.stringify(drawing));
    expect(result.schemaValid).toBe(true);
    expect(result.constraintsValid).toBe(false);
    expect(result.errors.some((e) => e.shapeIndex === 1)).toBe(true);
    expect(result.errors.some((e) => e.shapeIndex === 2 && e.message.includes("line"))).toBe(true);
  });

  it("rejects degenerate lines, zero-area triangles/polygons, and point curves", () => {
    const drawing = makeValidDrawing({
      shapes: [
        { type: "line", x1: 50, y1: 50, x2: 51, y2: 50, stroke: "#000000" },
        {
          type: "triangle",
          points: [
            [10, 10],
            [50, 50],
            [90, 90],
          ],
          fill: "#FF0000",
        },
        {
          type: "curve",
          start: [100, 100],
          cp1: [100, 100],
          end: [100, 100],
          stroke: "#0000FF",
        },
      ],
    });

    expect(computePolygonArea([[10, 10], [50, 50], [90, 90]])).toBe(0);
    const result = validateDrawingResponse(JSON.stringify(drawing));
    expect(result.constraintsValid).toBe(false);
    expect(result.errors.filter((e) => e.message.includes("Degenerate"))).toHaveLength(3);
  });

  it("allows horizontal and vertical clock hands and relaxed horizon hills", () => {
    const drawing = makeValidDrawing({
      shapes: [
        // Relaxed horizon hill extending past bottom edge
        { type: "ellipse", cx: 200, cy: 420, rx: 280, ry: 100, fill: "#22C55E" },
        // Clock face
        { type: "circle", cx: 200, cy: 200, r: 90, fill: "#FFFFFF", stroke: "#111827", strokeWidth: 4 },
        // Horizontal hour hand (3:00)
        { type: "line", x1: 200, y1: 200, x2: 260, y2: 200, stroke: "#111827", strokeWidth: 3 },
        // Vertical minute hand (12:00)
        { type: "line", x1: 200, y1: 200, x2: 200, y2: 125, stroke: "#111827", strokeWidth: 2 },
      ],
    });

    const result = validateDrawingResponse(JSON.stringify(drawing));
    expect(result.valid).toBe(true);
  });

  it("enforces strictBounds (e.g., T09) including rotated shapes", () => {
    const drawing = makeValidDrawing({
      shapes: [
        { type: "rect", x: 160, y: 40, width: 80, height: 200, fill: "#111827" },
        { type: "circle", cx: 200, cy: 90, r: 22, fill: "#EF4444" },
        { type: "circle", cx: 200, cy: 140, r: 22, fill: "#FACC15" },
        { type: "circle", cx: 200, cy: 190, r: 22, fill: "#22C55E" },
        // Exceeds strictBounds max 410
        { type: "rect", x: 190, y: 240, width: 20, height: 220, fill: "#6B7280" },
      ],
    });

    const relaxed = validateDrawingResponse(JSON.stringify(drawing));
    expect(relaxed.valid).toBe(true);

    const strict = validateDrawingResponse(JSON.stringify(drawing), {
      constraints: { strictBounds: true },
    });
    expect(strict.constraintsValid).toBe(false);
    expect(strict.errors.some((e) => e.shapeIndex === 4 && e.message.includes("Strict bounds"))).toBe(
      true,
    );

    // Rotated rect bbox check
    const rotBox = getShapeBoundingBox({
      type: "rect",
      x: 150,
      y: 150,
      width: 100,
      height: 100,
      rotation: 45,
      fill: "#000",
    });
    expect(rotBox.maxX - rotBox.minX).toBeCloseTo(Math.SQRT2 * 100, 4);
  });

  it("normalizes #RGB and #RRGGBB for distinct colors and excludes background", () => {
    const drawing = makeValidDrawing({
      background: "#123456",
      shapes: [
        { type: "circle", cx: 100, cy: 100, r: 30, fill: "#f00" },
        { type: "circle", cx: 200, cy: 100, r: 30, fill: "#FF0000" },
        { type: "rect", x: 50, y: 200, width: 80, height: 80, fill: "#00ff00" },
      ],
    });

    expect(normalizeHexColor("#f00")).toBe("#FF0000");

    const pass2 = validateDrawingResponse(JSON.stringify(drawing), {
      constraints: { minDistinctColors: 2 },
    });
    expect(pass2.valid).toBe(true);
    expect(pass2.diagnostics?.distinctColors).toEqual(["#00FF00", "#FF0000"]);

    const fail3 = validateDrawingResponse(JSON.stringify(drawing), {
      constraints: { minDistinctColors: 3 },
    });
    expect(fail3.valid).toBe(false);
    expect(fail3.errors[0]?.path).toBe("constraints.distinctColors");
  });

  it("enforces Palette Lock on both background and shapes", () => {
    const palette = ["#0F172A", "#F43F5E", "#F59E0B", "#FEF3C7"];
    const valid = makeValidDrawing({
      background: "#0f172a",
      shapes: [
        { type: "rect", x: 0, y: 260, width: 400, height: 140, fill: "#f43f5e" },
        { type: "circle", cx: 200, cy: 220, r: 50, fill: "#F59E0B" },
        { type: "rect", x: 185, y: 120, width: 30, height: 140, fill: "#fef3c7" },
      ],
    });
    expect(
      validateDrawingResponse(JSON.stringify(valid), {
        constraints: { allowedPalette: palette },
      }).valid,
    ).toBe(true);

    const offPalette = makeValidDrawing({
      background: "#FFFFFF",
      shapes: [
        { type: "rect", x: 0, y: 260, width: 400, height: 140, fill: "#34D399" },
        { type: "circle", cx: 200, cy: 220, r: 50, fill: "#F59E0B" },
        { type: "rect", x: 185, y: 120, width: 30, height: 140, fill: "#FEF3C7" },
      ],
    });
    const res = validateDrawingResponse(JSON.stringify(offPalette), {
      constraints: { allowedPalette: palette },
    });
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.path === "background")).toBe(true);
    expect(res.errors.some((e) => e.path === "shapes[0].fill" && e.shapeIndex === 0)).toBe(true);
    expect(formatValidationErrorsForPrompt(res.errors).length).toBe(2);
  });

  it("enforces required primitive types (e.g., T11 curve or polygon)", () => {
    const noCurveOrPoly = makeValidDrawing();
    const fail = validateDrawingResponse(JSON.stringify(noCurveOrPoly), {
      constraints: { requireAnyOfTypes: ["curve", "polygon"] },
    });
    expect(fail.valid).toBe(false);
    expect(fail.errors[0]?.path).toBe("constraints.requiredTypes");

    const withCurve = makeValidDrawing({
      shapes: [
        ...noCurveOrPoly.shapes,
        {
          type: "curve",
          start: [100, 100],
          cp1: [200, 20],
          end: [300, 100],
          stroke: "#F43F5E",
          strokeWidth: 4,
        },
      ],
    });
    const pass = validateDrawingResponse(JSON.stringify(withCurve), {
      constraints: { requireAnyOfTypes: ["curve", "polygon"] },
    });
    expect(pass.valid).toBe(true);
  });

  it("excludes full-bleed background shapes from nonBackgroundCoveragePct diagnostic", () => {
    const drawing = makeValidDrawing({
      shapes: [
        // 100% canvas backdrop -> excluded from diagnostic coverage
        { type: "rect", x: 0, y: 0, width: 400, height: 400, fill: "#0F172A" },
        // 100x100 square = 10,000 / 160,000 = 6.25%
        { type: "rect", x: 150, y: 150, width: 100, height: 100, fill: "#F59E0B" },
        { type: "circle", cx: 200, cy: 200, r: 20, fill: "#FEF3C7" },
      ],
    });

    const result = validateDrawingResponse(JSON.stringify(drawing));
    expect(result.valid).toBe(true);
    expect(result.diagnostics?.nonBackgroundCoveragePct).toBeGreaterThan(5);
    expect(result.diagnostics?.nonBackgroundCoveragePct).toBeLessThan(15);
  });

  it("allows small on-canvas closed shapes (stars, thin clock hands) while rejecting partially off-canvas ones", () => {
    const onCanvas = makeValidDrawing({
      shapes: [
        { type: "circle", cx: 50, cy: 50, r: 1.5, fill: "#FFFFFF" },
        { type: "rect", x: 100, y: 100, width: 80, height: 3, fill: "#111827" },
        { type: "circle", cx: 200, cy: 200, r: 30, fill: "#FACC15" },
      ],
    });
    expect(validateDrawingResponse(JSON.stringify(onCanvas)).valid).toBe(true);

    const clippedSmall = makeValidDrawing({
      shapes: [
        { type: "circle", cx: 0, cy: 50, r: 1.5, fill: "#FFFFFF" },
        { type: "rect", x: 100, y: 100, width: 80, height: 3, fill: "#111827" },
        { type: "circle", cx: 200, cy: 200, r: 30, fill: "#FACC15" },
      ],
    });
    const res = validateDrawingResponse(JSON.stringify(clippedSmall));
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.shapeIndex === 0)).toBe(true);
  });

  it("computes quadratic Bezier extremum and rotated-ellipse bounding boxes accurately", () => {
    // Curve from (0, 200) -> cp1 (200, 0) -> (400, 200): peak at t=0.5 is y = 100
    const bezierBox = getShapeBoundingBox({
      type: "curve",
      start: [0, 200],
      cp1: [200, 0],
      end: [400, 200],
      stroke: "#000000",
    });
    expect(bezierBox.minY).toBeCloseTo(100, 5);
    expect(bezierBox.maxY).toBeCloseTo(200, 5);

    // Ellipse rx=60, ry=20 rotated 90 degrees -> half-extents swap to hx=20, hy=60
    const ellipseBox = getShapeBoundingBox({
      type: "ellipse",
      cx: 200,
      cy: 200,
      rx: 60,
      ry: 20,
      rotation: 90,
      fill: "#000000",
    });
    expect(ellipseBox.minX).toBeCloseTo(180, 5);
    expect(ellipseBox.maxX).toBeCloseTo(220, 5);
    expect(ellipseBox.minY).toBeCloseTo(140, 5);
    expect(ellipseBox.maxY).toBeCloseTo(260, 5);
  });

  it("rejects out-of-range anchors, enforces shape count limits, and ignores explicit undefined constraint overrides", () => {
    const outOfRange = makeValidDrawing({
      shapes: [
        { type: "circle", cx: -150, cy: 200, r: 200, fill: "#FACC15" },
        { type: "rect", x: 100, y: 100, width: 100, height: 100, fill: "#EF4444" },
        { type: "circle", cx: 200, cy: 200, r: 30, fill: "#2563EB" },
      ],
    });
    const anchorRes = validateDrawingResponse(JSON.stringify(outOfRange));
    expect(anchorRes.valid).toBe(false);
    expect(anchorRes.errors.some((e) => e.shapeIndex === 0 && e.message.includes("Anchor"))).toBe(true);

    const tooFew = makeValidDrawing({
      shapes: [{ type: "circle", cx: 200, cy: 200, r: 30, fill: "#2563EB" }],
    });
    const undefRes = validateDrawingResponse(JSON.stringify(tooFew), {
      constraints: { minShapes: undefined, maxShapes: undefined },
    });
    expect(undefRes.valid).toBe(false);
    expect(undefRes.errors[0]?.path).toBe("shapes");

    const tooManyRes = validateDrawingResponse(JSON.stringify(makeValidDrawing()), {
      constraints: { minShapes: 1, maxShapes: 2 },
    });
    expect(tooManyRes.valid).toBe(false);
    expect(tooManyRes.errors[0]?.path).toBe("shapes");
  });
});

describe("Baseline tasks & constraint formatting", () => {
  it("defines 12 unique baseline tasks and generates matching constraint bullets", () => {
    expect(BASELINE_TASKS).toHaveLength(12);
    const ids = new Set(BASELINE_TASKS.map((t) => t.id));
    expect(ids.size).toBe(12);

    const t12 = BASELINE_TASKS.find((t) => t.id === "T12")!;
    const bullets = formatConstraintBullets(t12.constraints);
    expect(bullets.some((b) => b.includes("6 and 22 shapes"))).toBe(true);
    expect(bullets.some((b) => b.includes("#0F172A"))).toBe(true);

    const tenShapes = resolveConstraintsForMode("ten_shapes");
    expect(tenShapes.maxShapes).toBe(10);
  });
});
