import { describe, expect, it } from "vitest";
import { buildExportSvgString, escapeXml } from "../web/src/utils/svg-export";

describe("SVG export utility", () => {
  it("XML-escapes title and shape labels and applies SVG defaults cleanly", () => {
    expect(escapeXml(`A & <B> "C" 'D'`)).toBe(
      "A &amp; &lt;B&gt; &quot;C&quot; &apos;D&apos;",
    );

    const svg = buildExportSvgString({
      title: `Sun & <Moon> "1"`,
      background: "#0F172A",
      shapes: [
        {
          type: "circle",
          cx: 100,
          cy: 100,
          r: 25,
          stroke: "#F59E0B",
          label: `ring <1> & "gold"`,
        },
        {
          type: "rect",
          x: 150,
          y: 160,
          width: 40,
          height: 20,
          rotation: 30,
          fill: "#F43F5E",
          stroke: "#FEF3C7",
          strokeWidth: 0,
        },
        {
          type: "curve",
          start: [20, 300],
          cp1: [200, 220],
          end: [380, 300],
          stroke: "#FEF3C7",
          strokeWidth: 4,
        },
      ],
    });

    expect(svg).toContain('viewBox="0 0 400 400"');
    expect(svg).toContain("<title>Sun &amp; &lt;Moon&gt; &quot;1&quot;</title>");
    expect(svg).toContain('data-label="ring &lt;1&gt; &amp; &quot;gold&quot;"');
    // Omitted fill must default to "none", strokeWidth defaults to 2 when stroked
    expect(svg).toContain('fill="none" stroke="#F59E0B" stroke-width="2"');
    // Rect rotation pivots around center (150+20=170, 160+10=170) and strokeWidth: 0 suppresses stroke cleanly
    expect(svg).toContain('transform="rotate(30 170 170)"');
    expect(svg).toContain('fill="#F43F5E" stroke="none"');
    expect(svg).not.toContain('stroke-width="0"');
    // Quadratic Bezier path
    expect(svg).toContain('d="M 20 300 Q 200 220 380 300"');
  });
});
