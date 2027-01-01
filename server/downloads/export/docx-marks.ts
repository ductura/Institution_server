// The shapes of image-marks.ts as a Word drawing: one group with the picture and, over it, lines,
// frames, texts and enlarged details. Word keeps them as its own shapes, so they can be edited.
import { TEXT_INSET, type CutSides, type MarkShape } from "./image-marks.ts";
import { xmlEscape } from "./xml.ts";

const EMU_PER_TWIP = 635;
const emu = (twips: number): number => Math.round(twips * EMU_PER_TWIP);
export const srcRect = (cut: CutSides): string => {
  const at = (side: keyof CutSides) => Math.round(cut[side] * 1000);
  return `<a:srcRect l="${at("left")}" t="${at("top")}" r="${at("right")}" b="${at("bottom")}"/>`;
};

const solid = (color: string): string => `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>`;
const NO_FILL = "<a:noFill/>";

type Box = { x: number; y: number; width: number; height: number };
const geometry = (at: Box, preset: string, flip = ""): string =>
  `<a:xfrm${flip}><a:off x="${emu(at.x)}" y="${emu(at.y)}"/><a:ext cx="${emu(at.width)}" cy="${emu(at.height)}"/></a:xfrm>` +
  `<a:prstGeom prst="${preset}"><a:avLst/></a:prstGeom>`;

const shape = (
  id: number,
  connector: boolean,
  properties: string,
  text = "",
  inset = emu(TEXT_INSET),
): string =>
  `<wps:wsp><wps:cNvPr id="${id}" name="Mark ${id}"/>${connector ? "<wps:cNvCnPr/>" : "<wps:cNvSpPr/>"}` +
  `<wps:spPr>${properties}</wps:spPr>${text}` +
  `<wps:bodyPr wrap="${inset === 0 ? "none" : "square"}" lIns="${inset}" tIns="0" rIns="${inset}" bIns="0" anchor="ctr"/></wps:wsp>`;

function shapeXml(s: MarkShape, id: number, rel: string): string {
  switch (s.kind) {
    case "line": {
      const { from, to } = s;
      const at = {
        x: Math.min(from.x, to.x),
        y: Math.min(from.y, to.y),
        width: Math.abs(to.x - from.x),
        height: Math.abs(to.y - from.y),
      };
      const flip = (to.x < from.x ? ' flipH="1"' : "") + (to.y < from.y ? ' flipV="1"' : "");
      const heads =
        (s.heads === "both" ? '<a:headEnd type="triangle" w="lg" len="lg"/>' : "") +
        (s.heads === "none" ? "" : '<a:tailEnd type="triangle" w="lg" len="lg"/>');
      return shape(
        id,
        true,
        `${geometry(at, "line", flip)}<a:ln w="${emu(s.width)}">${solid(s.color)}${heads}</a:ln>`,
      );
    }
    case "frame":
      return shape(
        id,
        false,
        `${geometry(s, "rect")}${NO_FILL}<a:ln w="${emu(s.line)}">${solid(s.color)}</a:ln>`,
      );
    case "text": {
      const size = s.size / 10;
      const run =
        `<w:rPr>${s.round ? "<w:b/>" : ""}<w:color w:val="${s.color}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr>` +
        `<w:t xml:space="preserve">${xmlEscape(s.text)}</w:t>`;
      // Its own spacing, so the text stays in its place also where the faculty spaces the lines.
      const paragraph = `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/><w:jc w:val="center"/></w:pPr><w:r>${run}</w:r></w:p>`;
      return shape(
        id,
        false,
        `${geometry(s, s.round ? "ellipse" : "rect")}${solid(s.fill)}<a:ln>${NO_FILL}</a:ln>`,
        `<wps:txbx><w:txbxContent>${paragraph}</w:txbxContent></wps:txbx>`,
        // A number of two digits stands on one line of its small circle.
        s.round ? 0 : undefined,
      );
    }
    case "picture":
      return (
        `<pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Mark ${id}"/><pic:cNvPicPr/></pic:nvPicPr>` +
        `<pic:blipFill><a:blip r:embed="${rel}"/>${srcRect(s.cut)}<a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
        `<pic:spPr>${geometry(s, "rect")}</pic:spPr></pic:pic>`
      );
  }
}

/** Identifiers of the shapes, apart from those of the drawings of the document. */
const MARK_IDS = 1_000_000;
const MARKS_PER_IMAGE = 1000;

/**
 * The drawing for Word 2010 and later with its marks, and `plain`, the picture alone, for a reader
 * without groups of shapes. `placed` puts a graphic where the picture stands.
 */
export function markedDrawing(input: {
  readonly shapes: readonly MarkShape[];
  readonly picture: string;
  readonly rel: string;
  /** The number of the drawing in the document. */
  readonly n: number;
  readonly cx: number;
  readonly cy: number;
  readonly placed: (graphic: string) => string;
}): string {
  const { shapes, picture, rel, n, cx, cy, placed } = input;
  const plain = placed(
    `<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">${picture}</a:graphicData>`,
  );
  if (shapes.length === 0) return plain;
  const marks = shapes.map((s, i) => shapeXml(s, MARK_IDS + n * MARKS_PER_IMAGE + i, rel)).join("");
  const size = `<a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/>`;
  const group = placed(
    `<a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup"><wpg:wgp><wpg:cNvGrpSpPr/>` +
      `<wpg:grpSpPr><a:xfrm>${size}<a:chOff x="0" y="0"/><a:chExt cx="${cx}" cy="${cy}"/></a:xfrm></wpg:grpSpPr>` +
      `${picture}${marks}</wpg:wgp></a:graphicData>`,
  );
  return (
    `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup" xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">` +
    `<mc:Choice Requires="wpg">${group}</mc:Choice><mc:Fallback>${plain}</mc:Fallback></mc:AlternateContent>`
  );
}
