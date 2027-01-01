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
  MAX_TAB_STOPS,
  TAB_STOP_POSITION_BOUNDS,
  markV5Type,
  newNodeId,
  validateParagraphStyles,
  type BlockLayout,
  type DocumentColor,
  type MarkV5,
  type ParagraphAlignment,
  type ParagraphIndent,
  type ParagraphStyle,
  type TabStop,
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
const EXPORT_STYLES: ReadonlySet<string> = new Set([
  "DefinitionTerm",
  "DefinitionDescription",
  "HorizontalLine",
]);
const WRITTEN_FOR_WORK = /^OwnStyle[1-9][0-9]*$/u;
const INDENT_TWIPS = 360;
const MAX_PARENTS = 10;
/** The contract counts the UTF-16 units of a name, the document its characters. */
const MAX_NAME_UNITS = 60;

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

const WHOLE_NUMBER = /^-?[0-9]+$/u;

/** A whole decimal number as Word writes it, never -0; anything else is not said. */
const numberOf = (element: XmlElement | undefined, name: string): number | undefined => {
  const value = element === undefined ? undefined : attributeOf(element, W_NS, name);
  return value === undefined || !WHOLE_NUMBER.test(value) ? undefined : Number(value) + 0;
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

const TAB_ALIGNMENTS: ReadonlyMap<string, TabStop["align"]> = new Map([
  ["left", "left"],
  ["start", "left"],
  ["center", "center"],
  ["right", "right"],
  ["end", "right"],
  ["decimal", "decimal"],
]);
const TAB_LEADERS: ReadonlyMap<string, NonNullable<TabStop["leader"]>> = new Map([
  ["dot", "dots"],
  ["middleDot", "dots"],
  ["hyphen", "dashes"],
  ["underscore", "line"],
  ["heavy", "line"],
]);

/** What a w:tabs says of each position: its stop, or null where it clears one of the style. */
type Tabs = ReadonlyMap<number, TabStop | null>;

function tabsOf(pPr: XmlElement | undefined): Tabs {
  const tabs = new Map<number, TabStop | null>();
  const list = pPr === undefined ? undefined : childW(pPr, "tabs");
  for (const tab of list === undefined ? [] : elementsOf(list)) {
    const position = numberOf(tab, "pos");
    if (position === undefined || !within(position, TAB_STOP_POSITION_BOUNDS)) continue;
    const align = TAB_ALIGNMENTS.get(valOf(tab) ?? "");
    const leader = TAB_LEADERS.get(attributeOf(tab, W_NS, "leader") ?? "");
    if (align !== undefined) tabs.set(position, { position, align, ...(leader ? { leader } : {}) });
    else if (valOf(tab) === "clear") tabs.set(position, null);
  }
  return tabs;
}

/** The stops left to right, the nearest `MAX_TAB_STOPS` of them; undefined without one. */
function stopsOf(tabs: Tabs): TabStop[] | undefined {
  const stops = [...tabs.values()]
    .flatMap((stop) => stop ?? [])
    .sort((a, b) => a.position - b.position)
    .slice(0, MAX_TAB_STOPS);
  return stops.length === 0 ? undefined : stops;
}

/** The stops of the style a paragraph has, which its own add to; undefined: tab stops are not read. */
export type StylesStops = readonly TabStop[] | undefined;

/** Alignment, indent and layout of one w:pPr, as the export writes them. */
export function paragraphLookOf(pPr: XmlElement | undefined, stops?: StylesStops): OwnLook {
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
  if (stops !== undefined && childW(pPr, "tabs") !== undefined) {
    const under = stops.map((stop) => [stop.position, stop] as const);
    const own = stopsOf(new Map([...under, ...tabsOf(pPr)]));
    if (own !== undefined) layout.tabStops = own;
  }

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

/**
 * What one w:rPr says of each mark a style may carry: its value, null when it turns it off,
 * absent when it says nothing.
 */
type MarkKind = "bold" | "italic" | "smallCaps" | "textColor" | "letterSpacing" | "underline";
type Marks = Partial<Record<MarkKind, MarkV5 | null>>;

function marksOf(rPr: XmlElement | undefined): Marks {
  const marks: Marks = {};
  if (rPr === undefined) return marks;
  const flag = (kind: "bold" | "italic" | "smallCaps", name: string) => {
    const element = childW(rPr, name);
    if (element !== undefined) marks[kind] = toggle(element) ? kind : null;
  };
  flag("bold", "b");
  flag("italic", "i");
  flag("smallCaps", "smallCaps");
  const colour = childW(rPr, "color");
  if (colour !== undefined) {
    const color = colorOf(valOf(colour), "text");
    marks.textColor = color === undefined ? null : { type: "textColor", color };
  }
  const spacing = childW(rPr, "spacing");
  const twips = numberOf(spacing, "val");
  if (spacing !== undefined)
    marks.letterSpacing =
      twips !== undefined && twips !== 0 && within(twips, LETTER_SPACING_BOUNDS)
        ? { type: "letterSpacing", twips }
        : null;
  // A style takes only the plain underline (§2.24): another line or colour stays underlined.
  const underline = childW(rPr, "u");
  if (underline !== undefined) marks.underline = valOf(underline) === "none" ? null : "underline";
  return marks;
}

const listOf = (marks: Marks): MarkV5[] => {
  const order = (mark: MarkV5) => (MARK_V5_ORDER as readonly string[]).indexOf(markV5Type(mark));
  return Object.values(marks)
    .flatMap((mark) => mark ?? [])
    .sort((a, b) => order(a) - order(b));
};

/** What one style element says itself: null for a border or a shading it takes away. */
type Parsed = {
  readonly name: string | undefined;
  readonly basedOn: string | undefined;
  readonly marks: Marks;
  readonly align: ParagraphAlignment | undefined;
  readonly indent: ParagraphIndent | undefined;
  readonly layout: Record<string, unknown>;
  readonly tabs: Tabs;
};

function parse(element: XmlElement): Parsed {
  const pPr = childW(element, "pPr");
  const { align, indent, layout } = paragraphLookOf(pPr);
  const off = (name: string, value: unknown) =>
    value === undefined && pPr !== undefined && childW(pPr, name) !== undefined;
  return {
    name: valOf(childW(element, "name")),
    basedOn: valOf(childW(element, "basedOn")),
    marks: marksOf(childW(element, "rPr")),
    align,
    indent,
    layout: {
      ...layout,
      ...(off("pBdr", layout?.border) ? { border: null } : {}),
      ...(off("shd", layout?.shading) ? { shading: null } : {}),
    },
    tabs: tabsOf(pPr),
  };
}

/** The direct children of a run that show it: a run without one of these shows nothing. */
const SHOWN: ReadonlySet<string> = new Set(["t", "sym", "tab", "noBreakHyphen"]);

function runCancels(rPr: XmlElement | undefined, look: OwnLook): boolean {
  const own = marksOf(rPr);
  return (look.marks ?? []).some((mark) => own[markV5Type(mark) as MarkKind] === null);
}

/**
 * Whether a paragraph takes away something its style sets, on itself or on a part of its text.
 * Marks and layout of a document only add to a style, so such a paragraph cannot keep it.
 */
export function cancelsStyle(paragraph: XmlElement, look: OwnLook): boolean {
  const pPr = childW(paragraph, "pPr");
  const direct = paragraphLookOf(pPr, look.layout?.tabStops).layout;
  const taken = (name: string, set: unknown, kept: unknown) =>
    set !== undefined && kept === undefined && pPr !== undefined && childW(pPr, name) !== undefined;
  if (
    taken("pBdr", look.layout?.border, direct?.border) ||
    taken("shd", look.layout?.shading, direct?.shading) ||
    taken("tabs", look.layout?.tabStops, direct?.tabStops)
  )
    return true;
  const within = (element: XmlElement): boolean =>
    elementsOf(element).some((child) => {
      // Deleted text is not read, and a paragraph of a text box has its own style.
      if (child.ns === W_NS && ["del", "pPr", "p"].includes(child.local)) return false;
      if (child.ns !== W_NS || child.local !== "r") return within(child);
      const shows = elementsOf(child).some((one) => one.ns === W_NS && SHOWN.has(one.local));
      return shows && runCancels(childW(child, "rPr"), look);
    });
  return within(paragraph);
}

type Read = { readonly name: string; readonly look: OwnLook };

const isOn = (value: string | undefined) =>
  value !== undefined && ["1", "true", "on"].includes(value.toLowerCase());

export type OwnStyles = ReturnType<typeof createOwnStyles>;

export function createOwnStyles(
  root: XmlElement | null,
  uuid: (() => string) | undefined,
  /** Also the tab stops of a style. */
  withTabs = false,
) {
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
  // Each style element is read once, however many styles are based on it.
  const parts = new Map<string, Parsed | undefined>();
  const partOf = (id: string): Parsed | undefined => {
    if (!parts.has(id)) {
      const element = custom.get(id);
      parts.set(id, element && parse(element));
    }
    return parts.get(id);
  };
  const known = new Map<string, Read | null>();
  const read = (id: string): Read | null => {
    const found = known.get(id);
    if (found !== undefined) return found;
    let marks: Marks = {};
    let align: ParagraphAlignment | undefined;
    let indent: ParagraphIndent | undefined;
    let layout: Record<string, unknown> = {};
    let tabs: Tabs = new Map();
    const seen = new Set<string>();
    let at: string | undefined = id;
    while (at !== undefined && seen.size < MAX_PARENTS && !seen.has(at)) {
      seen.add(at);
      const part = partOf(at);
      if (part === undefined) break;
      // The nearer style wins, property by property, also when it takes one away.
      marks = { ...part.marks, ...marks };
      layout = { ...part.layout, ...layout };
      tabs = new Map([...part.tabs, ...tabs]);
      align ??= part.align;
      indent ??= part.indent;
      at = part.basedOn;
    }
    const list = listOf(marks);
    const stops = withTabs ? stopsOf(tabs) : undefined;
    if (stops !== undefined) layout.tabStops = stops;
    const set = Object.entries(layout).filter(([, value]) => value !== null);
    const look: OwnLook = {
      ...(align === undefined ? {} : { align }),
      ...(indent === undefined ? {} : { indent }),
      ...(set.length === 0 ? {} : { layout: Object.fromEntries(set) as BlockLayout }),
      ...(list.length === 0 ? {} : { marks: list }),
    };
    const name = partOf(id)?.name;
    // A name or a value the document or the contract refuses leaves the paragraphs without a style.
    const style =
      name !== undefined &&
      name.length <= MAX_NAME_UNITS &&
      validateParagraphStyles([{ id: CHECK_ID, name, ...look }], []) !== null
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
    // Past the limit nothing more is read.
    if (used.size >= MAX_PARAGRAPH_STYLES) return undefined;
    const style = read(id);
    const key = style?.name.normalize("NFC").toLowerCase();
    if (!style || key === undefined || names.has(key)) return undefined;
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
