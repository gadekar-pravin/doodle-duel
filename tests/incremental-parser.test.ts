import { describe, expect, it } from "vitest";
import {
  IncrementalDrawingParser,
  type IncrementalParseEvent,
} from "../shared/incremental-parser";
import type { Drawing, Shape } from "../shared/schema";

const SAMPLE_DRAWING: Drawing = {
  title: 'Penguin & "10 shapes": [{}] \\\\ Rainbow 🌈',
  background: "#E6F4FF",
  shapes: [
    {
      type: "curve",
      start: [40, 140],
      cp1: [200, 10],
      end: [360, 140],
      stroke: "#FF3B30",
      strokeWidth: 10,
      opacity: 0.9,
      label: 'rainbow "arc" } 1',
    },
    {
      type: "ellipse",
      cx: 200,
      cy: 210,
      rx: 35,
      ry: 52,
      rotation: -12,
      fill: "#1F2937",
      label: "penguin_body",
    },
    {
      type: "circle",
      cx: 145,
      cy: 315,
      r: 34,
      stroke: "#111827",
      strokeWidth: 5,
      label: "rear_wheel",
    },
    {
      type: "polygon",
      points: [
        [200, 160],
        [230, 175],
        [200, 190],
        [185, 175],
      ],
      fill: "#F59E0B",
      label: "beak_badge",
    },
    {
      type: "rect",
      x: 140,
      y: 280,
      width: 120,
      height: 12,
      rx: 4,
      rotation: 5,
      fill: "#2563EB",
    },
    {
      type: "triangle",
      points: [
        [180, 260],
        [200, 220],
        [220, 260],
      ],
      fill: "#F8FAFC",
    },
    {
      type: "line",
      x1: 145,
      y1: 315,
      x2: 255,
      y2: 315,
      stroke: "#111827",
      strokeWidth: 4,
    },
  ],
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function runChunks(chunks: string[]): IncrementalParseEvent[] {
  const parser = new IncrementalDrawingParser();
  const events: IncrementalParseEvent[] = [];
  for (const chunk of chunks) {
    events.push(...parser.push(chunk));
  }
  events.push(...parser.flush());
  return events;
}

describe("IncrementalDrawingParser", () => {
  it("extracts identical shapes, title, and background across 1-char, fixed, and 50 random chunk splits", () => {
    const fullJson = JSON.stringify(SAMPLE_DRAWING, null, 2);
    const expected = JSON.parse(fullJson) as Drawing;

    const splitPatterns: string[][] = [
      [fullJson],
      [...fullJson], // 1-char splits
      ...([2, 3, 7, 13, 31].map((size) => {
        const parts: string[] = [];
        for (let i = 0; i < fullJson.length; i += size) {
          parts.push(fullJson.slice(i, i + size));
        }
        return parts;
      })),
    ];

    const rand = mulberry32(20261212);
    for (let trial = 0; trial < 50; trial++) {
      const parts: string[] = [];
      let pos = 0;
      while (pos < fullJson.length) {
        const len = 1 + Math.floor(rand() * 25);
        parts.push(fullJson.slice(pos, pos + len));
        pos += len;
      }
      splitPatterns.push(parts);
    }

    for (const chunks of splitPatterns) {
      const events = runChunks(chunks);
      const titles = events.filter((e) => e.type === "title");
      const backgrounds = events.filter((e) => e.type === "background");
      const previews = events.filter((e) => e.type === "shape_preview");

      expect(titles).toEqual([{ type: "title", title: expected.title }]);
      expect(backgrounds).toEqual([{ type: "background", color: expected.background }]);
      expect(previews.map((p) => p.shape)).toEqual(expected.shapes);
      expect(previews.map((p) => p.index)).toEqual(expected.shapes.map((_, idx) => idx));
    }
  });

  it("handles 1-byte UTF-8 chunks splitting multi-byte characters", () => {
    const fullJson = JSON.stringify(SAMPLE_DRAWING);
    const encoded = new TextEncoder().encode(fullJson);
    const parser = new IncrementalDrawingParser();
    const events: IncrementalParseEvent[] = [];

    for (let i = 0; i < encoded.length; i++) {
      events.push(...parser.pushBytes(encoded.subarray(i, i + 1)));
    }
    events.push(...parser.flush());

    const titleEvent = events.find((e) => e.type === "title");
    expect(titleEvent).toEqual({ type: "title", title: SAMPLE_DRAWING.title });

    const shapes = events
      .filter((e) => e.type === "shape_preview")
      .map((e) => e.shape);
    expect(shapes).toEqual(SAMPLE_DRAWING.shapes);
  });

  it("extracts background even when emitted after shapes and ignores nested shapes keys", () => {
    const raw = JSON.stringify({
      meta: {
        shapes: [{ type: "circle", cx: 1, cy: 1, r: 1, fill: "#000000" }],
        background: "#000000",
      },
      shapes: [
        { type: "circle", cx: 200, cy: 200, r: 50, fill: "#FF0000" },
        { type: "rect", x: 10, y: 10, width: 40, height: 40, fill: "#00FF00" },
      ],
      background: "#1E293B",
      title: "Late Background",
    });

    const events = runChunks([...raw]);
    const previews = events.filter((e) => e.type === "shape_preview");
    const bg = events.find((e) => e.type === "background");

    expect(previews).toHaveLength(2);
    expect((previews[0]?.shape as Extract<Shape, { type: "circle" }>).cx).toBe(200);
    expect(bg).toEqual({ type: "background", color: "#1E293B" });
  });

  it("emits shapes progressively as soon as each object closes and skips invalid preview shapes", () => {
    const parser = new IncrementalDrawingParser();

    const chunk1 = '{"title":"Stream","background":"#0F172A","shapes":[{"type":"circle","cx":100,"cy":100,"r":40,"fill":"#F59E0B"}';
    const e1 = parser.push(chunk1);
    expect(e1.some((e) => e.type === "background" && e.color === "#0F172A")).toBe(true);
    expect(e1.filter((e) => e.type === "shape_preview")).toEqual([
      {
        type: "shape_preview",
        index: 0,
        shape: { type: "circle", cx: 100, cy: 100, r: 40, fill: "#F59E0B" },
      },
    ]);

    // Second shape is invalid (r: -5) -> skipped; third shape is valid -> index 2
    const chunk2 = ',{"type":"circle","cx":50,"cy":50,"r":-5,"fill":"#FFF"},{"type":"rect","x":20,"y":20,"width":50,"height":50,"fill":"#F43F5E"}]}';
    const e2 = parser.push(chunk2);
    expect(e2).toEqual([
      {
        type: "shape_preview",
        index: 2,
        shape: { type: "rect", x: 20, y: 20, width: 50, height: 50, fill: "#F43F5E" },
      },
    ]);
  });

  it("handles fenced input, trailing prose, and non-object elements inside shapes", () => {
    const raw = [
      "```json\n",
      '{"title":"Fenced","background":"#0F172A","shapes":[null,42,"bad",[1,2],',
      '{"type":"circle","cx":120,"cy":120,"r":25,"fill":"#F59E0B"}]}',
      "\n```\nHere is your drawing!",
    ].join("");

    const events = runChunks([...raw]);
    expect(events.find((e) => e.type === "background")).toEqual({
      type: "background",
      color: "#0F172A",
    });
    expect(events.filter((e) => e.type === "shape_preview")).toEqual([
      {
        type: "shape_preview",
        index: 4,
        shape: { type: "circle", cx: 120, cy: 120, r: 25, fill: "#F59E0B" },
      },
    ]);
  });
});
