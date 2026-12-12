import {
  CANVAS_SIZE,
  resolveShapeStyle,
  type Shape,
} from "../../../shared/schema";

export function escapeXml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function formatCommonAttrs(shape: Shape): string {
  const style = resolveShapeStyle(shape);
  const attrs: string[] = [
    `fill="${escapeXml(style.fill)}"`,
    `stroke="${escapeXml(style.hasVisibleStroke ? style.stroke : "none")}"`,
  ];
  if (style.hasVisibleStroke) {
    attrs.push(`stroke-width="${style.strokeWidth}"`);
  }
  if (style.opacity !== 1) {
    attrs.push(`opacity="${style.opacity}"`);
  }
  if (shape.label) {
    attrs.push(`data-label="${escapeXml(shape.label)}"`);
  }
  return attrs.join(" ");
}

function renderShapeToSvgMarkup(shape: Shape): string {
  const common = formatCommonAttrs(shape);
  const titleTag = shape.label ? `<title>${escapeXml(shape.label)}</title>` : "";

  switch (shape.type) {
    case "circle":
      return titleTag
        ? `<circle cx="${shape.cx}" cy="${shape.cy}" r="${shape.r}" ${common}>${titleTag}</circle>`
        : `<circle cx="${shape.cx}" cy="${shape.cy}" r="${shape.r}" ${common} />`;
    case "ellipse": {
      const rot =
        shape.rotation !== undefined && shape.rotation !== 0
          ? ` transform="rotate(${shape.rotation} ${shape.cx} ${shape.cy})"`
          : "";
      return titleTag
        ? `<ellipse cx="${shape.cx}" cy="${shape.cy}" rx="${shape.rx}" ry="${shape.ry}"${rot} ${common}>${titleTag}</ellipse>`
        : `<ellipse cx="${shape.cx}" cy="${shape.cy}" rx="${shape.rx}" ry="${shape.ry}"${rot} ${common} />`;
    }
    case "rect": {
      const rxAttr = shape.rx !== undefined ? ` rx="${shape.rx}"` : "";
      const rot =
        shape.rotation !== undefined && shape.rotation !== 0
          ? ` transform="rotate(${shape.rotation} ${shape.x + shape.width / 2} ${shape.y + shape.height / 2})"`
          : "";
      return titleTag
        ? `<rect x="${shape.x}" y="${shape.y}" width="${shape.width}" height="${shape.height}"${rxAttr}${rot} ${common}>${titleTag}</rect>`
        : `<rect x="${shape.x}" y="${shape.y}" width="${shape.width}" height="${shape.height}"${rxAttr}${rot} ${common} />`;
    }
    case "triangle":
    case "polygon": {
      const pts = shape.points.map(([x, y]) => `${x},${y}`).join(" ");
      return titleTag
        ? `<polygon points="${pts}" ${common}>${titleTag}</polygon>`
        : `<polygon points="${pts}" ${common} />`;
    }
    case "line":
      return titleTag
        ? `<line x1="${shape.x1}" y1="${shape.y1}" x2="${shape.x2}" y2="${shape.y2}" stroke-linecap="round" ${common}>${titleTag}</line>`
        : `<line x1="${shape.x1}" y1="${shape.y1}" x2="${shape.x2}" y2="${shape.y2}" stroke-linecap="round" ${common} />`;
    case "curve": {
      const d = `M ${shape.start[0]} ${shape.start[1]} Q ${shape.cp1[0]} ${shape.cp1[1]} ${shape.end[0]} ${shape.end[1]}`;
      return titleTag
        ? `<path d="${d}" stroke-linecap="round" ${common}>${titleTag}</path>`
        : `<path d="${d}" stroke-linecap="round" ${common} />`;
    }
  }
}

export function buildExportSvgString(options: {
  title?: string;
  background?: string | null;
  shapes: readonly Shape[];
}): string {
  const bg = options.background ?? "#FFFFFF";
  const titleEl = options.title
    ? `  <title>${escapeXml(options.title)}</title>\n`
    : "";
  const shapeLines = options.shapes
    .map((s) => `  ${renderShapeToSvgMarkup(s)}`)
    .join("\n");

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CANVAS_SIZE} ${CANVAS_SIZE}" width="${CANVAS_SIZE}" height="${CANVAS_SIZE}">`,
    `${titleEl}  <rect x="0" y="0" width="${CANVAS_SIZE}" height="${CANVAS_SIZE}" fill="${escapeXml(bg)}" />`,
    shapeLines,
    `</svg>`,
    "",
  ].join("\n");
}

export function downloadSvgFile(filename: string, svgContent: string): void {
  const blob = new Blob([svgContent], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename.endsWith(".svg") ? filename : `${filename}.svg`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}
