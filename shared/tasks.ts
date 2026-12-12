import {
  ANCHOR_MAX,
  ANCHOR_MIN,
  CANVAS_SIZE,
  STRICT_MAX,
  STRICT_MIN,
  normalizeHexColor,
  type ShapeType,
} from "./schema";

export type GameMode = "free_draw" | "ten_shapes" | "palette_lock";

export interface TaskConstraints {
  minShapes: number;
  maxShapes: number;
  minDistinctColors?: number;
  allowedPalette?: readonly string[];
  strictBounds?: boolean;
  /** At least one shape must match one of the listed types. */
  requireAnyOfTypes?: readonly ShapeType[];
}

export interface PalettePreset {
  id: string;
  name: string;
  colors: readonly string[];
}

export interface PresetPrompt {
  id: string;
  label: string;
  prompt: string;
}

export type TaskCategory =
  | "Simple Object"
  | "10 Shapes Only"
  | "Multi-Object Scene"
  | "Geometric Precision"
  | "Curves & Polygons"
  | "Palette Lock";

export interface BaselineTask {
  id: string;
  category: TaskCategory;
  prompt: string;
  constraints: TaskConstraints;
}

export const GLOBAL_DEFAULT_CONSTRAINTS: TaskConstraints = {
  minShapes: 3,
  maxShapes: 40,
  strictBounds: false,
};

export const PALETTES: readonly PalettePreset[] = [
  {
    id: "sunset-coast",
    name: "Sunset Coast",
    colors: ["#0F172A", "#F43F5E", "#F59E0B", "#FEF3C7"],
  },
  {
    id: "bauhaus",
    name: "Bauhaus",
    colors: ["#F8FAFC", "#111827", "#E11D48", "#2563EB", "#FACC15"],
  },
  {
    id: "neon-synthwave",
    name: "Neon Synthwave",
    colors: ["#0B1026", "#FF2E97", "#00F5D4", "#FFD166", "#7B2CBF"],
  },
  {
    id: "mono-ink",
    name: "Mono Ink",
    colors: ["#FAFAFA", "#18181B", "#52525B", "#A1A1AA"],
  },
] as const;

export const PRESET_PROMPTS: readonly PresetPrompt[] = [
  {
    id: "penguin-bike",
    label: "Penguin on Bike",
    prompt: "A penguin riding a bicycle under a rainbow",
  },
  {
    id: "retro-rocket",
    label: "Retro Rocket",
    prompt: "A retro rocket blasting off through starry space",
  },
  {
    id: "campfire-night",
    label: "Campfire Night",
    prompt: "A campfire under a starry night sky with pine trees",
  },
  {
    id: "synthwave-sea",
    label: "Synthwave Sea",
    prompt: "A coastal lighthouse at sunset over glowing waves",
  },
] as const;

export const BASELINE_TASKS: readonly BaselineTask[] = [
  {
    id: "T01",
    category: "Simple Object",
    prompt: "A smiling sun in a blue sky",
    constraints: { minShapes: 5, maxShapes: 12, minDistinctColors: 2 },
  },
  {
    id: "T02",
    category: "Simple Object",
    prompt: "A red house with a brown roof, door, and two windows",
    constraints: { minShapes: 6, maxShapes: 15, minDistinctColors: 3 },
  },
  {
    id: "T03",
    category: "Simple Object",
    prompt: "A sailboat on wavy ocean water",
    constraints: { minShapes: 6, maxShapes: 18, minDistinctColors: 3 },
  },
  {
    id: "T04",
    category: "10 Shapes Only",
    prompt: "A recognizable cat face using at most 10 shapes",
    constraints: { minShapes: 4, maxShapes: 10, minDistinctColors: 2 },
  },
  {
    id: "T05",
    category: "10 Shapes Only",
    prompt: "A rocket blasting off using at most 10 shapes",
    constraints: { minShapes: 5, maxShapes: 10, minDistinctColors: 3 },
  },
  {
    id: "T06",
    category: "Multi-Object Scene",
    prompt: "A penguin riding a bicycle under a rainbow",
    constraints: { minShapes: 8, maxShapes: 30, minDistinctColors: 5 },
  },
  {
    id: "T07",
    category: "Multi-Object Scene",
    prompt: "A campfire under a starry night sky with pine trees",
    constraints: { minShapes: 8, maxShapes: 30, minDistinctColors: 4 },
  },
  {
    id: "T08",
    category: "Multi-Object Scene",
    prompt: "A robot watering a potted flower",
    constraints: { minShapes: 8, maxShapes: 30, minDistinctColors: 4 },
  },
  {
    id: "T09",
    category: "Geometric Precision",
    prompt: "A traffic light with red, yellow, and green lights centered on a pole",
    constraints: {
      minShapes: 5,
      maxShapes: 12,
      minDistinctColors: 4,
      strictBounds: true,
    },
  },
  {
    id: "T10",
    category: "Geometric Precision",
    prompt: "An analog clock showing 3:00 with a face, frame, and two hands",
    constraints: { minShapes: 5, maxShapes: 20, minDistinctColors: 3 },
  },
  {
    id: "T11",
    category: "Curves & Polygons",
    prompt: "A butterfly with symmetrical wings and antennae",
    constraints: {
      minShapes: 6,
      maxShapes: 20,
      minDistinctColors: 3,
      requireAnyOfTypes: ["curve", "polygon"],
    },
  },
  {
    id: "T12",
    category: "Palette Lock",
    prompt: "A coastal lighthouse at sunset",
    constraints: {
      minShapes: 6,
      maxShapes: 22,
      allowedPalette: ["#0F172A", "#F43F5E", "#F59E0B", "#FEF3C7"],
    },
  },
] as const;

export function getPaletteById(paletteId: string): PalettePreset | undefined {
  return PALETTES.find((p) => p.id === paletteId);
}

export function getBaselineTaskById(taskId: string): BaselineTask | undefined {
  return BASELINE_TASKS.find((t) => t.id === taskId);
}

export function resolveConstraintsForMode(
  mode: GameMode,
  paletteId?: string,
): TaskConstraints {
  switch (mode) {
    case "ten_shapes":
      return {
        ...GLOBAL_DEFAULT_CONSTRAINTS,
        minShapes: 3,
        maxShapes: 10,
      };
    case "palette_lock": {
      const palette = (paletteId ? getPaletteById(paletteId) : undefined) ?? PALETTES[0]!;
      return {
        ...GLOBAL_DEFAULT_CONSTRAINTS,
        allowedPalette: palette.colors,
      };
    }
    case "free_draw":
    default:
      return { ...GLOBAL_DEFAULT_CONSTRAINTS };
  }
}

export function formatConstraintBullets(constraints: TaskConstraints): string[] {
  const bullets: string[] = [
    `Use between ${constraints.minShapes} and ${constraints.maxShapes} shapes in the "shapes" array.`,
    `Target the ${CANVAS_SIZE}x${CANVAS_SIZE} coordinate space (0,0 top-left to ${CANVAS_SIZE},${CANVAS_SIZE} bottom-right).`,
  ];

  if (constraints.minDistinctColors !== undefined && constraints.minDistinctColors > 0) {
    bullets.push(
      `Use at least ${constraints.minDistinctColors} distinct visible hex colors across shape "fill" and stroked "stroke" values (excluding "background", "none", and strokeWidth 0).`,
    );
  }

  if (constraints.allowedPalette && constraints.allowedPalette.length > 0) {
    const normalized = constraints.allowedPalette.map(normalizeHexColor);
    bullets.push(
      `Palette Lock: every hex color used in "background" and all shapes' "fill" and "stroke" MUST be one of [${normalized.join(", ")}] (or "none" for fill/stroke).`,
    );
  }

  if (constraints.strictBounds) {
    bullets.push(
      `Strict bounds: every shape's bounding box must stay completely inside [${STRICT_MIN}, ${STRICT_MAX}] on both X and Y axes.`,
    );
  } else {
    bullets.push(
      `Keep all anchor coordinates within [${ANCHOR_MIN}, ${ANCHOR_MAX}] and ensure every shape intersects the visible [0, ${CANVAS_SIZE}] canvas.`,
    );
  }

  if (constraints.requireAnyOfTypes && constraints.requireAnyOfTypes.length > 0) {
    const typesList = constraints.requireAnyOfTypes.map((t) => `"${t}"`).join(" or ");
    bullets.push(`Include at least one shape of type ${typesList}.`);
  }

  return bullets;
}
