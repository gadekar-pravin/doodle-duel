import { z } from "zod";

export const CANVAS_SIZE = 400;
export const ANCHOR_MIN = -100;
export const ANCHOR_MAX = 500;
export const STRICT_MIN = -10;
export const STRICT_MAX = 410;
export const HEX_COLOR_REGEX = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function isHexColor(value: string | undefined): value is string {
  return typeof value === "string" && HEX_COLOR_REGEX.test(value);
}

export function normalizeHexColor(hex: string): string {
  const trimmed = hex.trim();
  if (!HEX_COLOR_REGEX.test(trimmed)) {
    throw new Error(`Invalid hex color: ${hex}`);
  }
  if (trimmed.length === 4) {
    const r = trimmed[1]!;
    const g = trimmed[2]!;
    const b = trimmed[3]!;
    return `#${r}${r}${g}${g}${b}${b}`.toUpperCase();
  }
  return trimmed.toUpperCase();
}

export const HexColorSchema = z
  .string()
  .regex(HEX_COLOR_REGEX, "Expected valid hex color (#RGB or #RRGGBB)");

export const ColorValueSchema = z.union([HexColorSchema, z.literal("none")]);

const FiniteNumber = z.number().finite();
export const PointSchema = z.tuple([FiniteNumber, FiniteNumber]);
const RotationSchema = FiniteNumber.min(-360).max(360).optional();

const BaseShapeFields = {
  fill: ColorValueSchema.optional(),
  stroke: ColorValueSchema.optional(),
  strokeWidth: FiniteNumber.min(0).max(40).optional(),
  opacity: FiniteNumber.min(0.05).max(1).optional(),
  label: z.string().max(32).optional(),
};

export const CircleShapeSchema = z.object({
  ...BaseShapeFields,
  type: z.literal("circle"),
  cx: FiniteNumber,
  cy: FiniteNumber,
  r: FiniteNumber.gt(0).max(CANVAS_SIZE),
});

export const EllipseShapeSchema = z.object({
  ...BaseShapeFields,
  type: z.literal("ellipse"),
  cx: FiniteNumber,
  cy: FiniteNumber,
  rx: FiniteNumber.gt(0).max(CANVAS_SIZE),
  ry: FiniteNumber.gt(0).max(CANVAS_SIZE),
  rotation: RotationSchema,
});

export const RectShapeSchema = z.object({
  ...BaseShapeFields,
  type: z.literal("rect"),
  x: FiniteNumber,
  y: FiniteNumber,
  width: FiniteNumber.gt(0),
  height: FiniteNumber.gt(0),
  rx: FiniteNumber.min(0).optional(),
  rotation: RotationSchema,
});

export const TriangleShapeSchema = z.object({
  ...BaseShapeFields,
  type: z.literal("triangle"),
  points: z.tuple([PointSchema, PointSchema, PointSchema]),
});

export const LineShapeSchema = z.object({
  ...BaseShapeFields,
  type: z.literal("line"),
  x1: FiniteNumber,
  y1: FiniteNumber,
  x2: FiniteNumber,
  y2: FiniteNumber,
});

export const CurveShapeSchema = z.object({
  ...BaseShapeFields,
  type: z.literal("curve"),
  start: PointSchema,
  cp1: PointSchema,
  end: PointSchema,
});

export const PolygonShapeSchema = z.object({
  ...BaseShapeFields,
  type: z.literal("polygon"),
  points: z.array(PointSchema).min(3).max(20),
});

export const ShapeSchema = z.discriminatedUnion("type", [
  CircleShapeSchema,
  EllipseShapeSchema,
  RectShapeSchema,
  TriangleShapeSchema,
  LineShapeSchema,
  CurveShapeSchema,
  PolygonShapeSchema,
]);

export const DrawingSchema = z.object({
  title: z.string().trim().min(1, "Title must be a non-empty string"),
  background: HexColorSchema.optional(),
  shapes: z.array(ShapeSchema),
});

export type Point = z.infer<typeof PointSchema>;
export type CircleShape = z.infer<typeof CircleShapeSchema>;
export type EllipseShape = z.infer<typeof EllipseShapeSchema>;
export type RectShape = z.infer<typeof RectShapeSchema>;
export type TriangleShape = z.infer<typeof TriangleShapeSchema>;
export type LineShape = z.infer<typeof LineShapeSchema>;
export type CurveShape = z.infer<typeof CurveShapeSchema>;
export type PolygonShape = z.infer<typeof PolygonShapeSchema>;
export type Shape = z.infer<typeof ShapeSchema>;
export type ShapeType = Shape["type"];
export type Drawing = z.infer<typeof DrawingSchema>;

export const KNOWN_ROOT_KEYS: ReadonlySet<string> = new Set([
  "title",
  "background",
  "shapes",
]);

const BASE_SHAPE_KEY_NAMES = ["type", "fill", "stroke", "strokeWidth", "opacity", "label"];

export const KNOWN_SHAPE_KEYS_BY_TYPE: Record<ShapeType, ReadonlySet<string>> = {
  circle: new Set([...BASE_SHAPE_KEY_NAMES, "cx", "cy", "r"]),
  ellipse: new Set([...BASE_SHAPE_KEY_NAMES, "cx", "cy", "rx", "ry", "rotation"]),
  rect: new Set([...BASE_SHAPE_KEY_NAMES, "x", "y", "width", "height", "rx", "rotation"]),
  triangle: new Set([...BASE_SHAPE_KEY_NAMES, "points"]),
  line: new Set([...BASE_SHAPE_KEY_NAMES, "x1", "y1", "x2", "y2"]),
  curve: new Set([...BASE_SHAPE_KEY_NAMES, "start", "cp1", "end"]),
  polygon: new Set([...BASE_SHAPE_KEY_NAMES, "points"]),
};

export interface ResolvedShapeStyle {
  fill: string;
  stroke: string;
  strokeWidth: number;
  opacity: number;
  hasVisibleFill: boolean;
  hasVisibleStroke: boolean;
}

export function resolveShapeStyle(shape: Shape): ResolvedShapeStyle {
  const fill = shape.fill ?? "none";
  const stroke = shape.stroke ?? "none";
  const strokeWidth = stroke !== "none" ? (shape.strokeWidth ?? 2) : 0;
  const opacity = shape.opacity ?? 1;

  return {
    fill,
    stroke,
    strokeWidth,
    opacity,
    hasVisibleFill: fill !== "none",
    hasVisibleStroke: stroke !== "none" && strokeWidth > 0,
  };
}
