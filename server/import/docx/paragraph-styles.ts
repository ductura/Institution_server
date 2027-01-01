// ED-POB-117-SRV: the student's own paragraph styles of a DOCX as `paragraphStyles` of document v5
// (docs/contracts/document-schema-v5.md §2.24), the reverse of the export (docx-format.ts). A style
// is the student's when it is a custom paragraph style that a paragraph of the text uses, or one the
// export wrote for the work (`OwnStyle1`), used or not. Only what the style and its own custom
// parents say is taken: what Normal and the defaults of the file say stays the faculty's.
import {
  BORDER_STYLES,
  BORDER_WIDTH_BOUNDS,
  DOCUMENT_COLORS,
  DOCUMENT_COLOR_HEX,
  LAYOUT_BOUNDS,
  LETTER_SPACING_BOUNDS,
  MARK_V5_ORDER,
  MAX_PARAGRAPH_INDENT,
  MAX_PARAGRAPH_STYLES,
  markV5Type,
  newNodeId,
  validateParagraphStyles,
  type BlockLayout,
  type DocumentColor,
  type MarkV5,
  type ParagraphAlignment,
  type ParagraphIndent,
  type ParagraphStyle,
} from "../../domain/index.ts";
import { childW, toggle, valOf, W_NS } from "./convert.ts";
import { attributeOf, elementsOf, type XmlElement } from "./xml.ts";

/** What a style or a paragraph says of its own look. */
export type OwnLook = {
  align?: ParagraphAlignment;
  indent?: ParagraphIndent;
  layout?: BlockLayout;
  marks?: MarkV5[];
};

/** The custom styles the export writes for itself, not for the student. */
const EXPORT_STYLES: ReadonlySet<string> = new Set(["DefinitionTerm", "DefinitionDescription"]);
const WRITTEN_FOR_WORK = /^OwnStyle[1-9][0-9]*$/u;
const INDENT_TWIPS = 360;
const MAX_PARENTS = 10;

const ALIGNMENTS: ReadonlyMap<string, ParagraphAlignment> = new Map([
  ["left", "left"],
  ["start", "left"],
  ["center", "center"],
  ["right", "right"],
  ["end", "right"],
  ["both", "justify"],
]);
const within = (value: number, { min, max }: { min: number; max: number }) =>
  Number.isInteger(value) && value >= min && value <= max;

const numberOf = (element: XmlElement | undefined, name: string): number | undefined => {
  const value = element === undefined ? undefined : attributeOf(element, W_NS, name);
  return value === undefined ? undefined : Number(value);
};

/** The named colour of the document with exactly this hex; another colour has no name. */
const colorOf = (hex: string | undefined, shade: "text" | "fill"): DocumentColor | undefined =>
  DOCUMENT_COLORS.find(
    (color) => DOCUMENT_COLOR_HEX[color][shade].slice(1).toLowerCase() === hex?.toLowerCase(),
  );

function borderOf(pPr: XmlElement): BlockLayout["border"] {
  const borders = childW(pPr, "pBdr");
  if (borders === undefined) return undefined;
  const sides = (["top", "right", "bottom", "left"] as const).flatMap((side) => {
    const line = childW(borders, side);
    const style = BORDER_STYLES.find((one) => one === valOf(line));
    const width = numberOf(line, "sz");
    if (line === undefined || style === undefined || width === undefined) return [];
    if (!within(width, BORDER_WIDTH_BOUNDS)) return [];
    const color = colorOf(attributeOf(line, W_NS, "color"), "text");
    return [{ side, style, width, color }];
  });
  const [first] = sides;
  if (first === undefined) return undefined;
  const { style, width, color } = first;
  return {
    sides: sides.map(({ side }) => side),
    style,
    width,
    ...(color === undefined ? {} : { color }),
  };
}

/** Alignment, indent and layout of one w:pPr, as the export writes them. */
export function paragraphLookOf(pPr: XmlElement | undefined): OwnLook {
  if (pPr === undefined) return {};
  const layout: Record<string, unknown> = {};
  const flag = (key: string, name: string) => {
    const element = childW(pPr, name);
    if (element !== undefined) layout[key] = toggle(element);
  };
  flag("keepWithNext", "keepNext");
  flag("keepTogether", "keepLines");
  flag("pageBreakBefore", "pageBreakBefore");
  flag("widowControl", "widowControl");
  const length = (key: keyof typeof LAYOUT_BOUNDS, value: number | undefined) => {
    if (value !== undefined && within(value, LAYOUT_BOUNDS[key])) layout[key] = value;
  };
  const spacing = childW(pPr, "spacing");
  length("spaceBefore", numberOf(spacing, "before"));
  length("spaceAfter", numberOf(spacing, "after"));
  const rule = spacing === undefined ? undefined : attributeOf(spacing, W_NS, "lineRule");
  const line = numberOf(spacing, "line");
  // Word counts a line in 240ths of single spacing, the document in percent.
  if (line !== undefined && (rule === undefined || rule === "auto"))
    length("lineSpacing", Math.round(line / 2.4));
  const ind = childW(pPr, "ind");
  const hanging = numberOf(ind, "hanging");
  length(
    "firstLineIndent",
    hanging !== undefined && hanging !== 0 ? -hanging : numberOf(ind, "firstLine"),
  );
  const border = borderOf(pPr);
  if (border !== undefined) layout.border = border;
  const shading = childW(pPr, "shd");
  const fill = colorOf(
    shading === undefined ? undefined : attributeOf(shading, W_NS, "fill"),
    "fill",
  );
  if (fill !== undefined) layout.shading = fill;

  const align = ALIGNMENTS.get(valOf(childW(pPr, "jc")) ?? "");
  const left = numberOf(ind, "left") ?? numberOf(ind, "start");
  const steps = left === undefined ? undefined : left / INDENT_TWIPS;
  const indent = steps !== undefined && within(steps, { min: 0, max: MAX_PARAGRAPH_INDENT });
  return {
    ...(align === undefined ? {} : { align }),
    ...(indent ? { indent: steps as ParagraphIndent } : {}),
    ...(Object.keys(layout).length === 0 ? {} : { layout: layout as BlockLayout }),
  };
}

function marksOf(rPr: XmlElement | undefined): MarkV5[] {
  if (rPr === undefined) return [];
  const marks: MarkV5[] = [];
  if (toggle(childW(rPr, "b"))) marks.push("bold");
  if (toggle(childW(rPr, "i"))) marks.push("italic");
  if (toggle(childW(rPr, "smallCaps"))) marks.push("smallCaps");
  const color = colorOf(valOf(childW(rPr, "color")), "text");
  if (color !== undefined) marks.push({ type: "textColor", color });
  const twips = numberOf(childW(rPr, "spacing"), "val");
  if (twips !== undefined && twips !== 0 && within(twips, LETTER_SPACING_BOUNDS))
    marks.push({ type: "letterSpacing", twips });
  // A style takes only the plain underline (§2.24): another line or colour stays underlined.
  const underline = childW(rPr, "u");
  if (underline !== undefined && valOf(underline) !== "none") marks.push("underline");
  const order = (mark: MarkV5) => (MARK_V5_ORDER as readonly string[]).indexOf(markV5Type(mark));
  return marks.sort((a, b) => order(a) - order(b));
}

type Read = { readonly name: string; readonly look: OwnLook };

const isOn = (value: string | undefined) =>
  value !== undefined && ["1", "true", "on"].includes(value.toLowerCase());

export type OwnStyles = ReturnType<typeof createOwnStyles>;

export function createOwnStyles(root: XmlElement | null, uuid: (() => string) | undefined) {
  const custom = new Map<string, XmlElement>();
  for (const style of root === null ? [] : elementsOf(root)) {
    const id = attributeOf(style, W_NS, "styleId");
    if (
      style.ns === W_NS &&
      style.local === "style" &&
      id !== undefined &&
      !EXPORT_STYLES.has(id) &&
      attributeOf(style, W_NS, "type") === "paragraph" &&
      isOn(attributeOf(style, W_NS, "customStyle"))
    )
      custom.set(id, style);
  }
  const known = new Map<string, Read | null>();
  const read = (id: string): Read | null => {
    const found = known.get(id);
    if (found !== undefined) return found;
    let look: OwnLook = {};
    const seen = new Set<string>();
    let at: string | undefined = id;
    while (at !== undefined && seen.size < MAX_PARENTS && !seen.has(at)) {
      seen.add(at);
      const element = custom.get(at);
      if (element === undefined) break;
      const marks = marksOf(childW(element, "rPr"));
      const own = paragraphLookOf(childW(element, "pPr"));
      const layout = { ...own.layout, ...look.layout };
      // The nearer style wins, property by property.
      look = {
        ...own,
        ...(marks.length === 0 ? {} : { marks }),
        ...look,
        ...(Object.keys(layout).length === 0 ? {} : { layout }),
      };
      at = valOf(childW(element, "basedOn"));
    }
    const element = custom.get(id);
    const name = element === undefined ? undefined : valOf(childW(element, "name"));
    // A name or a value the document refuses leaves the paragraphs without a style.
    const style =
      name !== undefined && validateParagraphStyles([{ id: CHECK_ID, name, ...look }], []) !== null
        ? { name, look }
        : null;
    known.set(id, style);
    return style;
  };

  const used = new Map<string, ParagraphStyle>();
  const names = new Set<string>();
  const take = (id: string): ParagraphStyle | undefined => {
    const found = used.get(id);
    if (found !== undefined) return found;
    const style = read(id);
    const key = style?.name.normalize("NFC").toLowerCase();
    if (!style || key === undefined || names.has(key) || used.size >= MAX_PARAGRAPH_STYLES)
      return undefined;
    names.add(key);
    const taken = { id: newNodeId(uuid), name: style.name, ...style.look };
    used.set(id, taken);
    return taken;
  };

  return {
    /** The style a paragraph names, if it is one of the student's. */
    of: (id: string | undefined): ParagraphStyle | undefined =>
      id === undefined ? undefined : take(id),
    /** The styles of the document, in the order of the file, with those the export wrote unused. */
    all(): ParagraphStyle[] {
      for (const id of custom.keys()) if (WRITTEN_FOR_WORK.test(id)) take(id);
      return [...custom.keys()].flatMap((id) => used.get(id) ?? []);
    },
  };
}

const CHECK_ID = "00000000-0000-4000-8000-000000000000";
