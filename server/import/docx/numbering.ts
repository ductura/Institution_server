// The lists of a DOCX as document v5 shows them (ED-POB-120-SRV; document-schema-v5.md §2.16
// and §2.17): the numbering part gives every list paragraph its level, its marker and the
// number Word shows. Counting follows Word: the counters belong to the abstract list, a list
// instance (w:num) begins again only with a startOverride, and a new higher item restarts the
// levels under it. `start` is then written only where document v5 would count another number.
// Only the closed values of a list are read, never its fonts, indents or text around a number.
import {
  isListStart,
  LEVEL_LIST_STYLES,
  LIST_LEVELS,
  MAX_LIST_START,
  type BulletListStyle,
  type DocumentNodeV5,
  type ListLevelV5,
  type OrderedListStyle,
} from "../../domain/index.ts";

import {
  childW,
  isW,
  styleOf,
  valOf,
  W_NS,
  type BlockKind,
  type Context,
  type ListKind,
  type StyleInfo,
} from "./convert.ts";
import { attributeOf, elementsOf, type XmlElement } from "./xml.ts";

/** Code points of the bullets Word and LibreOffice write, those of the Symbol and Wingdings fonts included. */
const BULLETS = new Map<number, BulletListStyle>(
  (
    [
      ["disc", [0x2022, 0x25cf, 0xb7, 0xf0b7, 0xf06c]],
      ["circle", [0x6f, 0x25e6, 0x25cb, 0xf0a1]],
      ["square", [0x25aa, 0x25a0, 0xa7, 0xf0a7, 0xf06e]],
      ["dash", [0x2d, 0x2013, 0x2014, 0x2212, 0xf02d]],
    ] as const
  ).flatMap(([style, points]) => points.map((point) => [point, style] as const)),
);
/** The nearest marker of document v5 for a number format; any other format is decimal. */
const LETTERS_AND_ROMAN = new Map<string, OrderedListStyle>([
  ["lowerLetter", "lowerLetterParen"],
  ["upperLetter", "upperLetterDot"],
  ["lowerRoman", "lowerRomanDot"],
  ["upperRoman", "upperRomanDot"],
]);

type Level = {
  readonly marker:
    | { kind: "bulletItem"; style: BulletListStyle | undefined }
    | { kind: "orderedItem"; style: OrderedListStyle }
    /** The level shows no marker at all. */
    | null;
  readonly start: number;
  /** Restarts after an item of a level below this number; 0 never. */
  readonly restart: number;
  readonly style: string | undefined;
};
type Abstract = {
  readonly levels: ReadonlyMap<number, Level>;
  /** The number last shown at each level; undefined begins again. */
  readonly counters: (number | undefined)[];
};
type Instance = {
  readonly abstract: Abstract;
  readonly own: ReadonlyMap<number, Level>;
  readonly startOverrides: ReadonlyMap<number, number>;
  readonly begun: Set<number>;
};

/** A number document v5 can hold; a list from 0, or from nonsense, begins at 1. */
function startOf(element: XmlElement | undefined): number {
  const text = valOf(element);
  const value = text !== undefined && /^[0-9]+$/u.test(text) ? Number(text) : 1;
  return isListStart(value) ? value : 1;
}

function levelIndex(value: string | undefined): number | undefined {
  if (value === undefined || !/^[0-9]{1,3}$/u.test(value)) return undefined;
  return Math.min(Number(value), LIST_LEVELS - 1);
}

/** `%1.%2`, and the written-out `3.%2` the export uses where Word cannot count the levels above. */
const FIRST_LEVEL = /^(?:(?:%[1-9]|[0-9]+)\.)*%[1-9]$/u;
/** Below the first level "1.1" shows the number above it: a lone `%2` prints as a plain number. */
const LOWER_LEVEL = /^(?:(?:%[1-9]|[0-9]+)\.)+%[1-9]\.?$/u;

/**
 * The marker of a numbered level. "(i)" and "1.1" came to document v5 later than the other
 * styles, so the answers published without them (`full` false) keep the nearest one.
 */
function orderedStyle(
  format: string,
  text: string | undefined,
  index: number,
  full: boolean,
): OrderedListStyle {
  if (full && text !== undefined) {
    if (format === "lowerRoman" && /^\(%[1-9]\)$/u.test(text)) return "lowerRomanParens";
    const multilevel = index === 0 ? FIRST_LEVEL : LOWER_LEVEL;
    if (format === "decimal" && multilevel.test(text)) return "decimalMultilevel";
  }
  const decimal = text?.endsWith(")") === true ? "decimalParen" : "decimalDot";
  return LETTERS_AND_ROMAN.get(format) ?? decimal;
}

function readLevel(lvl: XmlElement, index: number, full: boolean): Level {
  const format = valOf(childW(lvl, "numFmt")) ?? "decimal";
  const text = valOf(childW(lvl, "lvlText"))?.trim();
  const numbered = text === undefined || /%[1-9]/u.test(text);
  let marker: Level["marker"];
  if (text === "" || (format === "none" && numbered)) marker = null;
  else if (format === "bullet" || !numbered) {
    const point = text?.length === 1 ? text.codePointAt(0) : undefined;
    marker = { kind: "bulletItem", style: point === undefined ? point : BULLETS.get(point) };
  } else {
    marker = { kind: "orderedItem", style: orderedStyle(format, text, index, full) };
  }
  const restart = valOf(childW(lvl, "lvlRestart"));
  return {
    marker,
    start: startOf(childW(lvl, "start")),
    restart: restart !== undefined && /^[0-9]$/u.test(restart) ? Number(restart) : index,
    style: valOf(childW(lvl, "pStyle")),
  };
}

function readLevels(parent: XmlElement, full: boolean): Map<number, Level> {
  const levels = new Map<number, Level>();
  for (const lvl of elementsOf(parent)) {
    if (!isW(lvl, "lvl")) continue;
    const index = levelIndex(attributeOf(lvl, W_NS, "ilvl"));
    if (index !== undefined && !levels.has(index)) levels.set(index, readLevel(lvl, index, full));
  }
  return levels;
}

/** The list instances by numId; each abstract list is read once and shared by its instances. */
function readInstances(numbering: XmlElement | null, full: boolean): Map<string, Instance> {
  const instances = new Map<string, Instance>();
  if (numbering === null || !isW(numbering, "numbering")) return instances;
  const abstracts = new Map<string, Abstract>();
  const byStyle = new Map<string, Abstract>();
  const links: [id: string, style: string][] = [];
  for (const element of elementsOf(numbering)) {
    const id = attributeOf(element, W_NS, "abstractNumId");
    if (!isW(element, "abstractNum") || id === undefined || abstracts.has(id)) continue;
    const abstract = { levels: readLevels(element, full), counters: [] };
    abstracts.set(id, abstract);
    const defines = valOf(childW(element, "styleLink"));
    if (defines !== undefined && !byStyle.has(defines)) byStyle.set(defines, abstract);
    const uses = valOf(childW(element, "numStyleLink"));
    if (uses !== undefined) links.push([id, uses]);
  }
  for (const [id, style] of links) {
    const target = byStyle.get(style);
    if (target !== undefined) abstracts.set(id, target);
  }
  for (const element of elementsOf(numbering)) {
    const id = attributeOf(element, W_NS, "numId");
    if (!isW(element, "num") || id === undefined || instances.has(id)) continue;
    const abstract = abstracts.get(valOf(childW(element, "abstractNumId")) ?? "");
    if (abstract === undefined) continue;
    const own = new Map<number, Level>();
    const startOverrides = new Map<number, number>();
    for (const override of elementsOf(element)) {
      const index = levelIndex(attributeOf(override, W_NS, "ilvl"));
      if (!isW(override, "lvlOverride") || index === undefined) continue;
      const start = childW(override, "startOverride");
      if (start !== undefined) startOverrides.set(index, startOf(start));
      const lvl = childW(override, "lvl");
      if (lvl !== undefined) own.set(index, readLevel(lvl, index, full));
    }
    instances.set(id, { abstract, own, startOverrides, begun: new Set() });
  }
  return instances;
}

/** The list of a paragraph: its own numPr first, then those along its style chain (at most 20). */
function referenceOf(paragraph: XmlElement, styles: Context["styles"]) {
  const pPr = childW(paragraph, "pPr");
  const numPr = pPr === undefined ? undefined : childW(pPr, "numPr");
  let numId = numPr === undefined ? undefined : valOf(childW(numPr, "numId"));
  const level = levelIndex(numPr === undefined ? undefined : valOf(childW(numPr, "ilvl")));
  let styleLevel: number | undefined;
  /** The style that gave the list, when the paragraph names none itself. */
  let from: StyleInfo | undefined;
  const chain = new Set<StyleInfo>();
  const id = valOf(pPr === undefined ? undefined : childW(pPr, "pStyle"));
  let style = id === undefined ? undefined : styleOf(styles, id);
  while (style !== undefined && chain.size < 20 && !chain.has(style)) {
    chain.add(style);
    if (numId === undefined && style.numId !== undefined) {
      numId = style.numId;
      from = style;
    }
    styleLevel ??= levelIndex(style.ilvl);
    style = style.basedOn;
  }
  return { numId, from, level, styleLevel, chain };
}

const levelOf = (instance: Instance, index: number) =>
  instance.own.get(index) ?? instance.abstract.levels.get(index);

/** The next number of a list at a level, as Word counts. */
function count(instance: Instance, index: number): number {
  const { abstract, startOverrides, begun } = instance;
  const { counters } = abstract;
  const override = startOverrides.get(index);
  const last = override !== undefined && !begun.has(index) ? undefined : counters[index];
  begun.add(index);
  const number =
    last === undefined
      ? (override ?? levelOf(instance, index)?.start ?? 1)
      : (last % MAX_LIST_START) + 1;
  counters[index] = number;
  for (let deeper = index + 1; deeper < LIST_LEVELS; deeper += 1) {
    if (index < (levelOf(instance, deeper)?.restart ?? deeper)) counters[deeper] = undefined;
  }
  return number;
}

/**
 * The kind of a paragraph with its list. A numbered heading or quote keeps its kind, but is
 * counted. Each paragraph is counted once: a table that does not fit is read a second time.
 */
export function createLists(numbering: XmlElement | null, full = false) {
  const instances = readInstances(numbering, full);
  const known = new WeakMap<XmlElement, BlockKind | ListKind>();
  // The list a style names and the style a level names are looked up once.
  const ofStyle = new Map<StyleInfo, Instance | undefined>();
  const ofLevel = new Map<Level, StyleInfo>();
  const instanceOf = (numId: string, from: StyleInfo | undefined) => {
    if (from === undefined) return instances.get(numId);
    if (!ofStyle.has(from)) ofStyle.set(from, instances.get(numId));
    return ofStyle.get(from);
  };
  const namedBy = (level: Level | undefined, styles: Context["styles"]) => {
    if (level?.style === undefined) return undefined;
    const style = ofLevel.get(level) ?? styleOf(styles, level.style);
    ofLevel.set(level, style);
    return style;
  };
  const read = (
    paragraph: XmlElement,
    kind: BlockKind,
    styles: Context["styles"],
  ): BlockKind | ListKind => {
    const { numId, from, level, styleLevel, chain } = referenceOf(paragraph, styles);
    const item = kind.kind === "bulletItem";
    // numId 0 takes a paragraph out of the list of its style.
    if (numId === undefined || numId === "0") return item ? { kind: "paragraph" } : kind;
    const instance = instanceOf(numId, from);
    let index = level;
    for (let i = 0; instance !== undefined && index === undefined && i < LIST_LEVELS; i += 1) {
      const style = namedBy(levelOf(instance, i), styles);
      if (style !== undefined && chain.has(style)) index = i;
    }
    index ??= styleLevel ?? 0;
    const at = index as ListLevelV5;
    const definition = instance === undefined ? undefined : levelOf(instance, index);
    // A list the file does not define stays a bullet, as the other routes read it.
    if (instance === undefined || definition === undefined) {
      return item ? { kind: "bulletItem", level: at } : kind;
    }
    const number = count(instance, index);
    const { marker } = definition;
    if (kind.kind === "heading" || kind.kind === "quote") {
      return marker === null ? kind : { ...kind, numbered: true };
    }
    if (!item) return kind;
    if (marker === null) return { kind: "paragraph" };
    if (marker.kind === "bulletItem") {
      const { style } = marker;
      const usual = style === undefined || style === LEVEL_LIST_STYLES.bulletItem[index % 3];
      return { kind: "bulletItem", level: at, ...(usual ? {} : { listStyle: style }) };
    }
    const usual = marker.style === LEVEL_LIST_STYLES.orderedItem[index % 3];
    return {
      kind: "orderedItem",
      level: at,
      ...(usual ? {} : { listStyle: marker.style }),
      number,
    };
  };
  return (paragraph: XmlElement, kind: BlockKind, styles: Context["styles"]) => {
    const found = known.get(paragraph) ?? read(paragraph, kind, styles);
    known.set(paragraph, found);
    return found;
  };
}

/** The numbers document v5 counts by itself (§2.17), so `start` is written only where needed. */
export function createListRun() {
  const run = Array.from({ length: LIST_LEVELS }, () => 0);
  const next = (level: number) => (run[level]! % MAX_LIST_START) + 1;
  return {
    /** The item with `start` when it would otherwise show another number than Word does. */
    numbered(node: DocumentNodeV5, number: number): DocumentNodeV5 {
      if (node.type !== "orderedItem" || next(node.level ?? 0) === number) return node;
      return { ...node, start: number };
    },
    /** A block that entered the content, counted as the editor and the exports count it. */
    push(node: DocumentNodeV5): void {
      if (node.type === "bulletItem") run.fill(0, node.level ?? 0);
      else if (node.type !== "orderedItem") run.fill(0);
      else {
        const level = node.level ?? 0;
        run[level] = node.start ?? next(level);
        run.fill(0, level + 1);
      }
    },
  };
}
