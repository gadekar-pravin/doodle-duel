import {
  ANCHOR_MAX,
  ANCHOR_MIN,
  CANVAS_SIZE,
  DrawingSchema,
  KNOWN_ROOT_KEYS,
  KNOWN_SHAPE_KEYS_BY_TYPE,
  STRICT_MAX,
  STRICT_MIN,
  isHexColor,
  normalizeHexColor,
  resolveShapeStyle,
  type Drawing,
  type Point,
  type Shape,
  type ShapeType,
} from "./schema";
import { GLOBAL_DEFAULT_CONSTRAINTS, type TaskConstraints } from "./tasks";

export interface ValidationError {
  stage: 1 | 2 | 3;
  path: string;
  message: string;
  shapeIndex?: number;
}

export interface ValidationDiagnostics {
  distinctColors: string[];
  shapeCount: number;
  nonBackgroundCoveragePct: number;
}

export interface ValidationResult {
  valid: boolean;
  strictJsonValid: boolean;
  schemaValid: boolean;
  constraintsValid: boolean;
  drawing?: Drawing;
  errors: ValidationError[];
  warnings: string[];
  diagnostics?: ValidationDiagnostics;
}

export interface ValidateOptions {
  constraints?: Partial<TaskConstraints>;
  finishReason?: "stop" | "length" | "safety" | "error";
}

export interface BoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const MIN_CANVAS_INTERSECTION = 4;
const MIN_LINE_LENGTH = 2;
const MIN_POLYGON_AREA = 4;
const BACKGROUND_EXCLUSION_FRACTION = 0.8;
const COVERAGE_GRID_SIZE = 40;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatZodPath(path: PropertyKey[]): { formatted: string; shapeIndex?: number } {
  if (path.length === 0) return { formatted: "root" };

  let formatted = "";
  let shapeIndex: number | undefined;

  for (let i = 0; i < path.length; i++) {
    const seg = path[i]!;
    if (typeof seg === "number") {
      formatted += `[${seg}]`;
      if (i === 1 && path[0] === "shapes") {
        shapeIndex = seg;
      }
    } else {
      const key = String(seg);
      formatted += formatted.length > 0 ? `.${key}` : key;
    }
  }

  return { formatted, shapeIndex };
}

function collectUnknownKeyWarnings(parsed: unknown): string[] {
  const warnings: string[] = [];
  if (!isPlainRecord(parsed)) return warnings;

  for (const key of Object.keys(parsed)) {
    if (!KNOWN_ROOT_KEYS.has(key)) {
      warnings.push(`Unknown root key "${key}" was stripped.`);
    }
  }

  if (Array.isArray(parsed.shapes)) {
    parsed.shapes.forEach((rawShape, index) => {
      if (!isPlainRecord(rawShape)) return;
      const type = rawShape.type;
      if (typeof type !== "string" || !(type in KNOWN_SHAPE_KEYS_BY_TYPE)) return;
      const knownKeys = KNOWN_SHAPE_KEYS_BY_TYPE[type as ShapeType];
      for (const key of Object.keys(rawShape)) {
        if (!knownKeys.has(key)) {
          warnings.push(`shapes[${index}] (${type}) unknown key "${key}" was stripped.`);
        }
      }
    });
  }

  return warnings;
}

function computeQuadraticBezierRange(p0: number, p1: number, p2: number): [number, number] {
  let min = Math.min(p0, p2);
  let max = Math.max(p0, p2);

  const denom = p0 - 2 * p1 + p2;
  if (denom !== 0) {
    const t = (p0 - p1) / denom;
    if (t > 0 && t < 1) {
      const mt = 1 - t;
      const val = mt * mt * p0 + 2 * mt * t * p1 + t * t * p2;
      if (val < min) min = val;
      if (val > max) max = val;
    }
  }

  return [min, max];
}

export function getShapeBoundingBox(shape: Shape): BoundingBox {
  switch (shape.type) {
    case "circle":
      return {
        minX: shape.cx - shape.r,
        minY: shape.cy - shape.r,
        maxX: shape.cx + shape.r,
        maxY: shape.cy + shape.r,
      };
    case "ellipse": {
      const rot = shape.rotation ?? 0;
      if (rot === 0) {
        return {
          minX: shape.cx - shape.rx,
          minY: shape.cy - shape.ry,
          maxX: shape.cx + shape.rx,
          maxY: shape.cy + shape.ry,
        };
      }
      const rad = (rot * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const hx = Math.hypot(shape.rx * cos, shape.ry * sin);
      const hy = Math.hypot(shape.rx * sin, shape.ry * cos);
      return {
        minX: shape.cx - hx,
        minY: shape.cy - hy,
        maxX: shape.cx + hx,
        maxY: shape.cy + hy,
      };
    }
    case "rect": {
      const rot = shape.rotation ?? 0;
      if (rot === 0) {
        return {
          minX: shape.x,
          minY: shape.y,
          maxX: shape.x + shape.width,
          maxY: shape.y + shape.height,
        };
      }
      const cx = shape.x + shape.width / 2;
      const cy = shape.y + shape.height / 2;
      const rad = (rot * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const corners: Point[] = [
        [shape.x, shape.y],
        [shape.x + shape.width, shape.y],
        [shape.x + shape.width, shape.y + shape.height],
        [shape.x, shape.y + shape.height],
      ];
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const [px, py] of corners) {
        const dx = px - cx;
        const dy = py - cy;
        const rx = cx + dx * cos - dy * sin;
        const ry = cy + dx * sin + dy * cos;
        if (rx < minX) minX = rx;
        if (ry < minY) minY = ry;
        if (rx > maxX) maxX = rx;
        if (ry > maxY) maxY = ry;
      }
      return { minX, minY, maxX, maxY };
    }
    case "triangle":
    case "polygon": {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const [px, py] of shape.points) {
        if (px < minX) minX = px;
        if (py < minY) minY = py;
        if (px > maxX) maxX = px;
        if (py > maxY) maxY = py;
      }
      return { minX, minY, maxX, maxY };
    }
    case "line":
      return {
        minX: Math.min(shape.x1, shape.x2),
        minY: Math.min(shape.y1, shape.y2),
        maxX: Math.max(shape.x1, shape.x2),
        maxY: Math.max(shape.y1, shape.y2),
      };
    case "curve": {
      const [minX, maxX] = computeQuadraticBezierRange(
        shape.start[0],
        shape.cp1[0],
        shape.end[0],
      );
      const [minY, maxY] = computeQuadraticBezierRange(
        shape.start[1],
        shape.cp1[1],
        shape.end[1],
      );
      return { minX, minY, maxX, maxY };
    }
  }
}

function getShapeAnchorPoints(shape: Shape): Point[] {
  switch (shape.type) {
    case "circle":
    case "ellipse":
      return [[shape.cx, shape.cy]];
    case "rect":
      return [[shape.x, shape.y]];
    case "triangle":
    case "polygon":
      return shape.points;
    case "line":
      return [
        [shape.x1, shape.y1],
        [shape.x2, shape.y2],
      ];
    case "curve":
      return [shape.start, shape.cp1, shape.end];
  }
}

export function computePolygonArea(points: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const [x1, y1] = points[i]!;
    const [x2, y2] = points[(i + 1) % points.length]!;
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum) / 2;
}

function pointsEqual(a: Point, b: Point): boolean {
  return a[0] === b[0] && a[1] === b[1];
}

function computeNonBackgroundCoveragePct(shapes: readonly Shape[]): number {
  const grid = new Uint8Array(COVERAGE_GRID_SIZE * COVERAGE_GRID_SIZE);
  const cellSize = CANVAS_SIZE / COVERAGE_GRID_SIZE;
  const canvasArea = CANVAS_SIZE * CANVAS_SIZE;

  for (const shape of shapes) {
    const style = resolveShapeStyle(shape);
    const rawBox = getShapeBoundingBox(shape);
    const pad =
      shape.type === "line" || shape.type === "curve" ? style.strokeWidth / 2 : 0;

    const minX = Math.max(0, rawBox.minX - pad);
    const minY = Math.max(0, rawBox.minY - pad);
    const maxX = Math.min(CANVAS_SIZE, rawBox.maxX + pad);
    const maxY = Math.min(CANVAS_SIZE, rawBox.maxY + pad);

    if (maxX <= minX || maxY <= minY) continue;

    const areaFraction = ((maxX - minX) * (maxY - minY)) / canvasArea;
    if (areaFraction >= BACKGROUND_EXCLUSION_FRACTION) continue;

    const colStart = Math.max(0, Math.floor(minX / cellSize));
    const colEnd = Math.min(COVERAGE_GRID_SIZE - 1, Math.floor((maxX - 1e-6) / cellSize));
    const rowStart = Math.max(0, Math.floor(minY / cellSize));
    const rowEnd = Math.min(COVERAGE_GRID_SIZE - 1, Math.floor((maxY - 1e-6) / cellSize));

    for (let row = rowStart; row <= rowEnd; row++) {
      for (let col = colStart; col <= colEnd; col++) {
        grid[row * COVERAGE_GRID_SIZE + col] = 1;
      }
    }
  }

  let covered = 0;
  for (let i = 0; i < grid.length; i++) {
    if (grid[i] === 1) covered++;
  }
  return Math.round((covered / grid.length) * 1000) / 10;
}

function validateStage3Constraints(
  drawing: Drawing,
  constraints: TaskConstraints,
): { errors: ValidationError[]; diagnostics: ValidationDiagnostics } {
  const errors: ValidationError[] = [];
  const distinctColors = new Set<string>();
  const normalizedPalette = constraints.allowedPalette
    ? constraints.allowedPalette.map(normalizeHexColor)
    : undefined;
  const allowedPaletteSet = normalizedPalette ? new Set(normalizedPalette) : undefined;
  const paletteLabel = normalizedPalette ? `[${normalizedPalette.join(", ")}]` : "";

  // 1. Shape count bounds
  if (
    drawing.shapes.length < constraints.minShapes ||
    drawing.shapes.length > constraints.maxShapes
  ) {
    errors.push({
      stage: 3,
      path: "shapes",
      message: `Expected between ${constraints.minShapes} and ${constraints.maxShapes} shapes, received ${drawing.shapes.length}.`,
    });
  }

  // 2. Background palette check
  if (allowedPaletteSet && drawing.background) {
    const normalizedBg = normalizeHexColor(drawing.background);
    if (!allowedPaletteSet.has(normalizedBg)) {
      errors.push({
        stage: 3,
        path: "background",
        message: `Color ${normalizedBg} is not in allowed palette ${paletteLabel}.`,
      });
    }
  }

  // 3. Per-shape semantic, geometry, bounds, and palette checks
  drawing.shapes.forEach((shape, index) => {
    const style = resolveShapeStyle(shape);
    const shapePath = `shapes[${index}]`;

    // Visibility
    if (shape.type === "line" || shape.type === "curve") {
      if (!style.hasVisibleStroke) {
        errors.push({
          stage: 3,
          path: shapePath,
          shapeIndex: index,
          message: `Open "${shape.type}" shape must have a visible hex stroke with strokeWidth > 0.`,
        });
      }
    } else if (!style.hasVisibleFill && !style.hasVisibleStroke) {
      errors.push({
        stage: 3,
        path: shapePath,
        shapeIndex: index,
        message: `Shape is invisible: provide a hex fill or a hex stroke with strokeWidth > 0.`,
      });
    }

    // Distinct colors (visible shape colors only, excluding "none" and background)
    if (style.hasVisibleFill && isHexColor(style.fill)) {
      distinctColors.add(normalizeHexColor(style.fill));
    }
    if (style.hasVisibleStroke && isHexColor(style.stroke)) {
      distinctColors.add(normalizeHexColor(style.stroke));
    }

    // Palette Lock on shape fill/stroke
    if (allowedPaletteSet) {
      if (isHexColor(shape.fill)) {
        const normFill = normalizeHexColor(shape.fill);
        if (!allowedPaletteSet.has(normFill)) {
          errors.push({
            stage: 3,
            path: `${shapePath}.fill`,
            shapeIndex: index,
            message: `Color ${normFill} is not in allowed palette ${paletteLabel}.`,
          });
        }
      }
      if (isHexColor(shape.stroke)) {
        const normStroke = normalizeHexColor(shape.stroke);
        if (!allowedPaletteSet.has(normStroke)) {
          errors.push({
            stage: 3,
            path: `${shapePath}.stroke`,
            shapeIndex: index,
            message: `Color ${normStroke} is not in allowed palette ${paletteLabel}.`,
          });
        }
      }
    }

    // Non-degenerate geometry
    if (shape.type === "line") {
      const length = Math.hypot(shape.x2 - shape.x1, shape.y2 - shape.y1);
      if (length < MIN_LINE_LENGTH) {
        errors.push({
          stage: 3,
          path: shapePath,
          shapeIndex: index,
          message: `Degenerate line: length ${length.toFixed(2)}px is less than ${MIN_LINE_LENGTH}px.`,
        });
      }
    } else if (shape.type === "triangle" || shape.type === "polygon") {
      const area = computePolygonArea(shape.points);
      if (area < MIN_POLYGON_AREA) {
        errors.push({
          stage: 3,
          path: shapePath,
          shapeIndex: index,
          message: `Degenerate ${shape.type}: area ${area.toFixed(2)}px² is less than ${MIN_POLYGON_AREA}px².`,
        });
      }
    } else if (shape.type === "curve") {
      if (pointsEqual(shape.start, shape.cp1) && pointsEqual(shape.cp1, shape.end)) {
        errors.push({
          stage: 3,
          path: shapePath,
          shapeIndex: index,
          message: `Degenerate curve: start, cp1, and end cannot all be identical.`,
        });
      }
    }

    // Bounds & canvas intersection
    const bbox = getShapeBoundingBox(shape);

    if (constraints.strictBounds) {
      if (
        bbox.minX < STRICT_MIN ||
        bbox.minY < STRICT_MIN ||
        bbox.maxX > STRICT_MAX ||
        bbox.maxY > STRICT_MAX
      ) {
        errors.push({
          stage: 3,
          path: shapePath,
          shapeIndex: index,
          message: `Strict bounds violation: bounding box [${Math.round(bbox.minX)}, ${Math.round(bbox.minY)}, ${Math.round(bbox.maxX)}, ${Math.round(bbox.maxY)}] exceeds [${STRICT_MIN}, ${STRICT_MAX}].`,
        });
      }
    } else {
      const anchors = getShapeAnchorPoints(shape);
      const outOfAnchorRange = anchors.some(
        ([ax, ay]) =>
          ax < ANCHOR_MIN || ax > ANCHOR_MAX || ay < ANCHOR_MIN || ay > ANCHOR_MAX,
      );
      if (outOfAnchorRange) {
        errors.push({
          stage: 3,
          path: shapePath,
          shapeIndex: index,
          message: `Anchor coordinates must lie within [${ANCHOR_MIN}, ${ANCHOR_MAX}].`,
        });
      }
    }

    // Canvas intersection check
    const isOpenShape = shape.type === "line" || shape.type === "curve";
    const pad = isOpenShape ? Math.max(style.strokeWidth / 2, 0.5) : 0;
    const interW =
      Math.min(CANVAS_SIZE, bbox.maxX + pad) - Math.max(0, bbox.minX - pad);
    const interH =
      Math.min(CANVAS_SIZE, bbox.maxY + pad) - Math.max(0, bbox.minY - pad);

    let intersectsEnough: boolean;
    if (isOpenShape) {
      intersectsEnough =
        interW > 0 && interH > 0 && Math.max(interW, interH) >= MIN_CANVAS_INTERSECTION;
    } else {
      const bboxW = bbox.maxX - bbox.minX;
      const bboxH = bbox.maxY - bbox.minY;
      const reqW = Math.min(MIN_CANVAS_INTERSECTION, bboxW);
      const reqH = Math.min(MIN_CANVAS_INTERSECTION, bboxH);
      intersectsEnough =
        bboxW > 0 &&
        bboxH > 0 &&
        interW + 1e-9 >= reqW &&
        interH + 1e-9 >= reqH;
    }

    if (!intersectsEnough) {
      errors.push({
        stage: 3,
        path: shapePath,
        shapeIndex: index,
        message: `Shape does not visibly intersect the [0, ${CANVAS_SIZE}] canvas.`,
      });
    }
  });

  // 4. Distinct colors minimum
  if (
    constraints.minDistinctColors !== undefined &&
    distinctColors.size < constraints.minDistinctColors
  ) {
    errors.push({
      stage: 3,
      path: "constraints.distinctColors",
      message: `Expected at least ${constraints.minDistinctColors} distinct shape colors, found ${distinctColors.size} (${[...distinctColors].join(", ") || "none"}).`,
    });
  }

  // 5. Required primitive types
  if (constraints.requireAnyOfTypes && constraints.requireAnyOfTypes.length > 0) {
    const hasRequired = drawing.shapes.some((s) =>
      constraints.requireAnyOfTypes!.includes(s.type),
    );
    if (!hasRequired) {
      errors.push({
        stage: 3,
        path: "constraints.requiredTypes",
        message: `Must include at least one shape of type ${constraints.requireAnyOfTypes.map((t) => `"${t}"`).join(" or ")}.`,
      });
    }
  }

  return {
    errors,
    diagnostics: {
      distinctColors: [...distinctColors].sort(),
      shapeCount: drawing.shapes.length,
      nonBackgroundCoveragePct: computeNonBackgroundCoveragePct(drawing.shapes),
    },
  };
}

export function validateDrawingResponse(
  rawText: string,
  options: ValidateOptions = {},
): ValidationResult {
  const constraints: TaskConstraints = {
    minShapes: options.constraints?.minShapes ?? GLOBAL_DEFAULT_CONSTRAINTS.minShapes,
    maxShapes: options.constraints?.maxShapes ?? GLOBAL_DEFAULT_CONSTRAINTS.maxShapes,
    strictBounds:
      options.constraints?.strictBounds ?? GLOBAL_DEFAULT_CONSTRAINTS.strictBounds,
    minDistinctColors: options.constraints?.minDistinctColors,
    allowedPalette: options.constraints?.allowedPalette,
    requireAnyOfTypes: options.constraints?.requireAnyOfTypes,
  };

  // Stage 1: Raw JSON syntax (no markdown fence stripping)
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText.trim());
  } catch (err) {
    const isTruncated = options.finishReason === "length";
    const parseMsg =
      err instanceof Error ? err.message : "Invalid JSON syntax";
    return {
      valid: false,
      strictJsonValid: false,
      schemaValid: false,
      constraintsValid: false,
      errors: [
        {
          stage: 1,
          path: "root",
          message: isTruncated
            ? "Your JSON was truncated at the token limit. Return fewer shapes so the complete JSON fits."
            : `Strict JSON parse failed (do not wrap in markdown fences or add prose): ${parseMsg}`,
        },
      ],
      warnings: [],
    };
  }

  // Stage 2: Zod schema validation
  const warnings = collectUnknownKeyWarnings(parsed);
  const schemaResult = DrawingSchema.safeParse(parsed);

  if (!schemaResult.success) {
    const errors: ValidationError[] = schemaResult.error.issues.map((issue) => {
      const { formatted, shapeIndex } = formatZodPath(issue.path);
      return {
        stage: 2,
        path: formatted,
        message: issue.message,
        ...(shapeIndex !== undefined ? { shapeIndex } : {}),
      };
    });

    return {
      valid: false,
      strictJsonValid: true,
      schemaValid: false,
      constraintsValid: false,
      errors,
      warnings,
    };
  }

  // Stage 3: Semantic & task constraints
  const drawing = schemaResult.data;
  const { errors: stage3Errors, diagnostics } = validateStage3Constraints(
    drawing,
    constraints,
  );

  if (stage3Errors.length > 0) {
    return {
      valid: false,
      strictJsonValid: true,
      schemaValid: true,
      constraintsValid: false,
      drawing,
      errors: stage3Errors,
      warnings,
      diagnostics,
    };
  }

  return {
    valid: true,
    strictJsonValid: true,
    schemaValid: true,
    constraintsValid: true,
    drawing,
    errors: [],
    warnings,
    diagnostics,
  };
}

export function formatValidationErrorsForPrompt(
  errors: readonly ValidationError[],
  maxErrors = 8,
): string[] {
  return errors.slice(0, maxErrors).map((err) => `${err.path}: ${err.message}`);
}
