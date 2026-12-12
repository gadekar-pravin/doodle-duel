import { isHexColor, ShapeSchema, type Shape } from "./schema";

export type IncrementalParseEvent =
  | { type: "title"; title: string }
  | { type: "background"; color: string }
  | { type: "shape_preview"; index: number; shape: Shape };

type RootExpecting = "key" | "colon" | "value" | "comma";

export class IncrementalDrawingParser {
  private buffer = "";
  private cursor = 0;
  private readonly decoder = new TextDecoder("utf-8");

  private rootStarted = false;
  private rootClosed = false;
  private readonly stack: Array<"{" | "["> = [];

  private inString = false;
  private escaped = false;
  private stringStartIndex = -1;

  private rootExpecting: RootExpecting = "key";
  private currentRootKey: string | null = null;
  private titleEmitted = false;
  private backgroundEmitted = false;

  private inShapesArray = false;
  private shapesCommaCount = 0;
  private shapeStartIndex = -1;

  /**
   * Feed a raw UTF-8 byte chunk and return any newly completed preview events.
   */
  pushBytes(bytes: Uint8Array): IncrementalParseEvent[] {
    const text = this.decoder.decode(bytes, { stream: true });
    return this.push(text);
  }

  /**
   * Flush any remaining buffered UTF-8 decoder state at end of stream.
   */
  flush(): IncrementalParseEvent[] {
    const tail = this.decoder.decode();
    return tail.length > 0 ? this.push(tail) : [];
  }

  /**
   * Feed a text delta and return any newly completed title, background, or shape preview events.
   */
  push(chunk: string): IncrementalParseEvent[] {
    if (chunk.length === 0 || this.rootClosed) {
      return [];
    }

    this.buffer += chunk;
    const events: IncrementalParseEvent[] = [];

    while (this.cursor < this.buffer.length && !this.rootClosed) {
      const i = this.cursor;
      const ch = this.buffer[i]!;
      this.cursor++;

      if (!this.rootStarted) {
        if (ch === "{") {
          this.rootStarted = true;
          this.stack.push("{");
          this.rootExpecting = "key";
        }
        continue;
      }

      if (this.inString) {
        if (this.escaped) {
          this.escaped = false;
          continue;
        }
        if (ch === "\\") {
          this.escaped = true;
          continue;
        }
        if (ch === '"') {
          this.inString = false;
          const rawStringLiteral = this.buffer.slice(this.stringStartIndex, i + 1);
          this.stringStartIndex = -1;
          this.handleClosedString(rawStringLiteral, events);
        }
        continue;
      }

      // Outside string literals
      if (ch === '"') {
        this.inString = true;
        this.escaped = false;
        this.stringStartIndex = i;
        continue;
      }

      if (ch === " " || ch === "\t" || ch === "\n" || ch === "\r") {
        continue;
      }

      const depth = this.stack.length;

      if (depth === 1) {
        if (ch === ":") {
          if (this.rootExpecting === "colon") {
            this.rootExpecting = "value";
          }
          continue;
        }
        if (ch === ",") {
          this.currentRootKey = null;
          this.rootExpecting = "key";
          continue;
        }
        if (ch === "}") {
          this.stack.pop();
          this.rootClosed = true;
          continue;
        }
        if (ch === "{" || ch === "[") {
          this.stack.push(ch);
          if (
            ch === "[" &&
            this.rootExpecting === "value" &&
            this.currentRootKey === "shapes"
          ) {
            this.inShapesArray = true;
            this.shapesCommaCount = 0;
            this.shapeStartIndex = -1;
          }
          continue;
        }
        // Other characters at depth 1 (numbers, true/false/null) are skipped until ',' or '}'
        continue;
      }

      // depth >= 2
      if (ch === "{") {
        if (this.inShapesArray && depth === 2) {
          this.shapeStartIndex = i;
        }
        this.stack.push("{");
        continue;
      }

      if (ch === "[") {
        this.stack.push("[");
        continue;
      }

      if (ch === ",") {
        if (this.inShapesArray && depth === 2) {
          this.shapesCommaCount++;
        }
        continue;
      }

      if (ch === "}") {
        if (this.stack[depth - 1] === "{") {
          this.stack.pop();
          const newDepth = this.stack.length;
          if (this.inShapesArray && newDepth === 2 && this.shapeStartIndex !== -1) {
            const rawShape = this.buffer.slice(this.shapeStartIndex, i + 1);
            this.shapeStartIndex = -1;
            const parsedShape = tryParsePreviewShape(rawShape);
            if (parsedShape) {
              events.push({
                type: "shape_preview",
                index: this.shapesCommaCount,
                shape: parsedShape,
              });
            }
          } else if (newDepth === 1) {
            this.currentRootKey = null;
            this.rootExpecting = "comma";
          }
        }
        continue;
      }

      if (ch === "]") {
        if (this.stack[depth - 1] === "[") {
          this.stack.pop();
          const newDepth = this.stack.length;
          if (newDepth === 1) {
            this.inShapesArray = false;
            this.shapeStartIndex = -1;
            this.currentRootKey = null;
            this.rootExpecting = "comma";
          }
        }
        continue;
      }
    }

    return events;
  }

  private handleClosedString(
    rawStringLiteral: string,
    events: IncrementalParseEvent[],
  ): void {
    if (this.stack.length !== 1) {
      return;
    }

    let decoded: string;
    try {
      decoded = JSON.parse(rawStringLiteral) as string;
    } catch {
      return;
    }

    if (this.rootExpecting === "key") {
      this.currentRootKey = decoded;
      this.rootExpecting = "colon";
      return;
    }

    if (this.rootExpecting === "value") {
      if (
        this.currentRootKey === "background" &&
        !this.backgroundEmitted &&
        isHexColor(decoded)
      ) {
        this.backgroundEmitted = true;
        events.push({ type: "background", color: decoded });
      } else if (
        this.currentRootKey === "title" &&
        !this.titleEmitted &&
        decoded.trim().length > 0
      ) {
        this.titleEmitted = true;
        events.push({ type: "title", title: decoded.trim() });
      }

      this.currentRootKey = null;
      this.rootExpecting = "comma";
    }
  }
}

function tryParsePreviewShape(rawShape: string): Shape | null {
  try {
    const parsed: unknown = JSON.parse(rawShape);
    const result = ShapeSchema.safeParse(parsed);
    return result.success ? result.data : null;
  } catch {
    return null;
  }
}
