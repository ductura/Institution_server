// The shapes of image-marks.ts as OpenDocument drawing: what stands over the picture in its group.
// The heads of arrows are drawn as triangles, as a named marker would need a part of its own in
// the styles of every document.
import { HEAD, TEXT_INSET, type CutSides, type MarkShape } from "./image-marks.ts";
import { inches } from "./odt-format.ts";

/** Names the automatic graphic style with these properties, and the one of the text on a shape. */
export type MarkStyles = {
  readonly graphic: (properties: string) => string;
  readonly text: (size: number, color: string, bold: boolean) => { paragraph: string; run: string };
  readonly escaped: (text: string) => string;
  /** The stored picture cut to `cut`, without its place. */
  readonly picture: (cut: CutSides, place: string) => string;
};

const stroke = (color: string, width: number): string =>
  `draw:stroke="solid" svg:stroke-color="#${color}" svg:stroke-width="${inches(width)}"`;
const box = (at: { x: number; y: number; width: number; height: number }): string =>
  `svg:x="${inches(at.x)}" svg:y="${inches(at.y)}" svg:width="${inches(at.width)}" svg:height="${inches(at.height)}"`;

type Point = { x: number; y: number };

function lineXml(s: Extract<MarkShape, { kind: "line" }>, styles: MarkStyles): string {
  const length = Math.hypot(s.to.x - s.from.x, s.to.y - s.from.y);
  const heads = s.heads === "both" ? 2 : s.heads === "end" ? 1 : 0;
  // A line shorter than its heads gets smaller ones.
  const head = heads === 0 ? 0 : Math.min(HEAD * s.width, length / heads);
  const step =
    length === 0
      ? { x: 0, y: 0 }
      : { x: (s.to.x - s.from.x) / length, y: (s.to.y - s.from.y) / length };
  const along = (p: Point, by: number): Point => ({ x: p.x + step.x * by, y: p.y + step.y * by });
  const triangle = (tip: Point, direction: 1 | -1): string => {
    const base = along(tip, -direction * head);
    const half = head / 2;
    const corners = [
      tip,
      { x: base.x - step.y * half, y: base.y + step.x * half },
      { x: base.x + step.y * half, y: base.y - step.x * half },
    ];
    const x = Math.min(...corners.map((c) => c.x));
    const y = Math.min(...corners.map((c) => c.y));
    const width = Math.max(1, Math.max(...corners.map((c) => c.x)) - x);
    const height = Math.max(1, Math.max(...corners.map((c) => c.y)) - y);
    const points = corners
      .map((c) => `${Math.round((c.x - x) * 10)},${Math.round((c.y - y) * 10)}`)
      .join(" ");
    const style = styles.graphic(
      `draw:stroke="none" draw:fill="solid" draw:fill-color="#${s.color}"`,
    );
    return `<draw:polygon draw:style-name="${style}" ${box({ x, y, width, height })} svg:viewBox="0 0 ${Math.round(width * 10)} ${Math.round(height * 10)}" draw:points="${points}"/>`;
  };
  const from = s.heads === "both" ? along(s.from, head) : s.from;
  const to = s.heads === "none" ? s.to : along(s.to, -head);
  const style = styles.graphic(`${stroke(s.color, s.width)} draw:fill="none"`);
  return (
    `<draw:line draw:style-name="${style}" svg:x1="${inches(from.x)}" svg:y1="${inches(from.y)}" svg:x2="${inches(to.x)}" svg:y2="${inches(to.y)}"/>` +
    (s.heads === "none" ? "" : triangle(s.to, 1)) +
    (s.heads === "both" ? triangle(s.from, -1) : "")
  );
}

export function markXml(s: MarkShape, styles: MarkStyles): string {
  switch (s.kind) {
    case "line":
      return lineXml(s, styles);
    case "frame":
      return `<draw:rect draw:style-name="${styles.graphic(`${stroke(s.color, s.line)} draw:fill="none"`)}" ${box(s)}/>`;
    case "picture":
      return styles.picture(s.cut, box(s));
    case "text": {
      const style = styles.graphic(
        `draw:stroke="none" draw:fill="solid" draw:fill-color="#${s.fill}" draw:textarea-horizontal-align="justify" draw:textarea-vertical-align="middle" draw:auto-grow-height="false" fo:wrap-option="wrap" fo:padding-top="0in" fo:padding-bottom="0in" fo:padding-left="${inches(TEXT_INSET)}" fo:padding-right="${inches(TEXT_INSET)}"`,
      );
      const { paragraph, run } = styles.text(s.size, s.color, s.round);
      const tag = s.round ? "draw:ellipse" : "draw:rect";
      return (
        `<${tag} draw:style-name="${style}" ${box(s)}><text:p text:style-name="${paragraph}">` +
        `<text:span text:style-name="${run}">${styles.escaped(s.text)}</text:span></text:p></${tag}>`
      );
    }
  }
}
