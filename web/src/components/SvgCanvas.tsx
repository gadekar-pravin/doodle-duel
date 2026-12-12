import {
  CANVAS_SIZE,
  resolveShapeStyle,
  type Shape,
} from "../../../shared/schema";
import type { PreviewShapeEntry } from "../hooks/useDrawStream";

export interface SvgCanvasProps {
  shapes: readonly PreviewShapeEntry[];
  background?: string | null;
  title?: string;
  visibleCount?: number;
  errorShapeIndices?: ReadonlySet<number>;
  highlightedIndex?: number | null;
  onHoverShape?: (index: number | null) => void;
  animatePopIn?: boolean;
  emptyLabel?: string;
}

function getTransform(shape: Shape): string | undefined {
  if (shape.type === "ellipse" && shape.rotation) {
    return `rotate(${shape.rotation} ${shape.cx} ${shape.cy})`;
  }
  if (shape.type === "rect" && shape.rotation) {
    const cx = shape.x + shape.width / 2;
    const cy = shape.y + shape.height / 2;
    return `rotate(${shape.rotation} ${cx} ${cy})`;
  }
  return undefined;
}

function renderShapeElement(
  entry: PreviewShapeEntry,
  options: {
    isError: boolean;
    isHighlighted: boolean;
    animatePopIn: boolean;
    onHoverShape?: (index: number | null) => void;
  },
) {
  const { shape, index } = entry;
  const style = resolveShapeStyle(shape);
  const transform = getTransform(shape);

  const commonProps = {
    fill: style.fill,
    stroke: style.hasVisibleStroke ? style.stroke : "none",
    strokeWidth: style.hasVisibleStroke ? style.strokeWidth : undefined,
    opacity: style.opacity,
    transform,
    className: options.animatePopIn ? "shape-pop-in" : undefined,
    style: { cursor: options.onHoverShape ? "pointer" : undefined },
    onMouseEnter: options.onHoverShape ? () => options.onHoverShape!(index) : undefined,
    onMouseLeave: options.onHoverShape ? () => options.onHoverShape!(null) : undefined,
  };

  const tooltip = shape.label ? `${shape.label} (#${index} ${shape.type})` : `#${index} ${shape.type}`;

  let primary: React.ReactNode;
  switch (shape.type) {
    case "circle":
      primary = (
        <circle cx={shape.cx} cy={shape.cy} r={shape.r} {...commonProps}>
          <title>{tooltip}</title>
        </circle>
      );
      break;
    case "ellipse":
      primary = (
        <ellipse
          cx={shape.cx}
          cy={shape.cy}
          rx={shape.rx}
          ry={shape.ry}
          {...commonProps}
        >
          <title>{tooltip}</title>
        </ellipse>
      );
      break;
    case "rect":
      primary = (
        <rect
          x={shape.x}
          y={shape.y}
          width={shape.width}
          height={shape.height}
          rx={shape.rx}
          {...commonProps}
        >
          <title>{tooltip}</title>
        </rect>
      );
      break;
    case "triangle":
    case "polygon":
      primary = (
        <polygon
          points={shape.points.map(([x, y]) => `${x},${y}`).join(" ")}
          {...commonProps}
        >
          <title>{tooltip}</title>
        </polygon>
      );
      break;
    case "line":
      primary = (
        <line
          x1={shape.x1}
          y1={shape.y1}
          x2={shape.x2}
          y2={shape.y2}
          strokeLinecap="round"
          {...commonProps}
        >
          <title>{tooltip}</title>
        </line>
      );
      break;
    case "curve":
      primary = (
        <path
          d={`M ${shape.start[0]} ${shape.start[1]} Q ${shape.cp1[0]} ${shape.cp1[1]} ${shape.end[0]} ${shape.end[1]}`}
          strokeLinecap="round"
          {...commonProps}
        >
          <title>{tooltip}</title>
        </path>
      );
      break;
  }

  // Optional red error outline or cyan hover highlight overlay (non-interactive so hover stays smooth)
  let overlay: React.ReactNode = null;
  if (options.isError || options.isHighlighted) {
    const overlayStroke = options.isHighlighted ? "#22D3EE" : "#EF4444";
    const overlayProps = {
      fill: "none",
      stroke: overlayStroke,
      strokeWidth: options.isHighlighted ? 3 : 2.5,
      strokeDasharray: options.isError && !options.isHighlighted ? "5 3" : undefined,
      transform,
      pointerEvents: "none" as const,
    };

    switch (shape.type) {
      case "circle":
        overlay = <circle cx={shape.cx} cy={shape.cy} r={shape.r + 2} {...overlayProps} />;
        break;
      case "ellipse":
        overlay = (
          <ellipse
            cx={shape.cx}
            cy={shape.cy}
            rx={shape.rx + 2}
            ry={shape.ry + 2}
            {...overlayProps}
          />
        );
        break;
      case "rect":
        overlay = (
          <rect
            x={shape.x - 1}
            y={shape.y - 1}
            width={shape.width + 2}
            height={shape.height + 2}
            rx={shape.rx}
            {...overlayProps}
          />
        );
        break;
      case "triangle":
      case "polygon":
        overlay = (
          <polygon
            points={shape.points.map(([x, y]) => `${x},${y}`).join(" ")}
            {...overlayProps}
          />
        );
        break;
      case "line":
        overlay = (
          <line
            x1={shape.x1}
            y1={shape.y1}
            x2={shape.x2}
            y2={shape.y2}
            strokeLinecap="round"
            {...overlayProps}
          />
        );
        break;
      case "curve":
        overlay = (
          <path
            d={`M ${shape.start[0]} ${shape.start[1]} Q ${shape.cp1[0]} ${shape.cp1[1]} ${shape.end[0]} ${shape.end[1]}`}
            strokeLinecap="round"
            {...overlayProps}
          />
        );
        break;
    }
  }

  return (
    <g key={`${index}-${shape.type}`}>
      {primary}
      {overlay}
    </g>
  );
}

export function SvgCanvas({
  shapes,
  background,
  title,
  visibleCount,
  errorShapeIndices,
  highlightedIndex,
  onHoverShape,
  animatePopIn = false,
  emptyLabel = "Waiting for prompt...",
}: SvgCanvasProps) {
  const sliced =
    visibleCount !== undefined ? shapes.slice(0, visibleCount) : shapes;
  const resolvedBg = background ?? "#FFFFFF";

  return (
    <div className="relative aspect-square w-full overflow-hidden rounded-lg border border-slate-700/80 bg-slate-950 shadow-inner">
      <svg
        viewBox={`0 0 ${CANVAS_SIZE} ${CANVAS_SIZE}`}
        className="h-full w-full block"
        role="img"
        aria-label={title ? `Drawing: ${title}` : "400 by 400 vector drawing canvas"}
      >
        {title ? <title>{title}</title> : null}
        <rect
          x={0}
          y={0}
          width={CANVAS_SIZE}
          height={CANVAS_SIZE}
          fill={resolvedBg}
        />
        {sliced.map((entry) =>
          renderShapeElement(entry, {
            isError: Boolean(errorShapeIndices?.has(entry.index)),
            isHighlighted: highlightedIndex === entry.index,
            animatePopIn,
            onHoverShape,
          }),
        )}
      </svg>

      {shapes.length === 0 ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-slate-950/75 px-4 text-center">
          <span className="text-sm text-slate-400">{emptyLabel}</span>
        </div>
      ) : null}
    </div>
  );
}
