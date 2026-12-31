import { LIST_LEVELS } from "../../domain/index.ts";
import {
  BULLET_MARKERS,
  bulletStyle,
  orderedStyle,
  shownNumber,
  type ExportBlock,
} from "./model.ts";
import { xmlEscape } from "./xml.ts";

type Item = Extract<ExportBlock, { kind: "bullet" | "ordered" }>;

/** Word's format of each style and its text: "%" is the number of the item. */
const FORMATS: Readonly<Record<Item["style"], readonly [format: string, text: string]>> = {
  decimalDot: ["decimal", "%."],
  decimalParen: ["decimal", "%)"],
  lowerLetterParen: ["lowerLetter", "%)"],
  upperLetterDot: ["upperLetter", "%."],
  lowerRomanDot: ["lowerRoman", "%."],
  upperRomanDot: ["upperRoman", "%."],
  lowerRomanParens: ["lowerRoman", "(%)"],
  decimalMultilevel: ["decimal", "%"],
  disc: ["bullet", BULLET_MARKERS.disc],
  circle: ["bullet", BULLET_MARKERS.circle],
  square: ["bullet", BULLET_MARKERS.square],
  dash: ["bullet", BULLET_MARKERS.dash],
};

/** A check box needs a font that has it; it also tells the box from the same character of a student. */
const CHECKBOX_FONT =
  '<w:rPr><w:rFonts w:ascii="Segoe UI Symbol" w:hAnsi="Segoe UI Symbol" w:eastAsia="Segoe UI Symbol" w:cs="Segoe UI Symbol"/></w:rPr>';

function levelOf(style: Item["style"], level: number, start = 1, own?: Item) {
  const [format, usual] = FORMATS[style];
  const box = own?.kind === "bullet" ? own.ownMarker : undefined;
  const text = own && box ? xmlEscape(own.marker) : usual;
  const marker = format === "bullet" ? text : text.replaceAll("%", `%${level + 1}`);
  const left = 567 + 360 * level;
  return `<w:lvl w:ilvl="${level}"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${marker}"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="${left}"/></w:tabs><w:ind w:left="${left}" w:hanging="283"/></w:pPr>${box === "checkbox" ? CHECKBOX_FONT : ""}</w:lvl>`;
}

function definition(bullet: boolean): string {
  const levels = Array.from({ length: LIST_LEVELS }, (_, i) =>
    levelOf(bullet ? bulletStyle(i) : orderedStyle(i), i),
  );
  return `<w:abstractNum w:abstractNumId="${bullet ? 1 : 0}"><w:multiLevelType w:val="multilevel"/>${levels.join("")}</w:abstractNum>`;
}

/** Word reads at most 31 characters of a level's text (MS-OI29500, 17.9.11). */
const MAX_LEVEL_TEXT = 31;

/** A level of 1.1: `above` is what stands before its own number; each level needs more room. */
function multilevelOf(level: number, above?: readonly number[], start = 1): string {
  const levels = Array.from({ length: level }, (_, i) => `%${i + 1}`);
  const own = `%${level + 1}`;
  const written = [...(above ?? levels), own].join(".");
  const text = written.length > MAX_LEVEL_TEXT ? [...levels, own].join(".") : written;
  const hanging = 340 + 200 * level;
  const left = 227 + 360 * level + hanging;
  return `<w:lvl w:ilvl="${level}"><w:start w:val="${start}"/><w:numFmt w:val="decimal"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="${left}"/></w:tabs><w:ind w:left="${left}" w:hanging="${hanging}"/></w:pPr></w:lvl>`;
}

const multilevelDefinition = (): string =>
  `<w:abstractNum w:abstractNumId="2"><w:multiLevelType w:val="multilevel"/>${Array.from({ length: LIST_LEVELS }, (_, i) => multilevelOf(i)).join("")}</w:abstractNum>`;

// Allocate one instance per restarted counter so skipped levels need no synthetic items. An
// item with a marker of its own needs an instance that writes its level again; a counter
// that goes on in another marker goes on from its number. Where the shown number begins
// again, so does the instance, so Word never counts further than the other exports.
export function createNumbering() {
  const instances: string[] = [];
  const active = new Map<string, { readonly id: number; readonly style: Item["style"] }>();
  // The list 1.1 Word counts by itself: its instance and the number last shown at each level.
  let counted: { readonly id: number; readonly shown: number[] } | undefined;
  // An item that list cannot count (its own start, a parent in another style) has the numbers
  // above it written out, so Word shows them as the other exports do.
  let written: { readonly id: number; readonly above: string; number: number } | undefined;
  const multilevel = (item: Extract<Item, { kind: "ordered" }>, parents: readonly number[]) => {
    const { level, number, starts } = item;
    const add = (override: string): number => {
      const id = instances.length + 1;
      instances.push(
        `<w:num w:numId="${id}"><w:abstractNumId w:val="2"/><w:lvlOverride w:ilvl="${level}"><w:startOverride w:val="${number}"/>${override}</w:lvlOverride></w:num>`,
      );
      return id;
    };
    const follows =
      !starts &&
      counted !== undefined &&
      parents.every((n, i) => counted?.shown[i] === n) &&
      (counted.shown[level] ?? 0) + 1 === number;
    if (follows || level === 0) {
      if (!follows || !counted) counted = { id: add(""), shown: [] };
      counted.shown.splice(level, Infinity, number);
      return counted.id;
    }
    // The instances share the counters of their list, so a level counted here is lost to `counted`
    // until the next item of the first level.
    for (let at = 1; counted && at <= level; at++) counted.shown[at] = NaN;
    const above = parents.join(".");
    if (starts || written?.above !== above || written.number + 1 !== number) {
      written = { id: add(multilevelOf(level, parents, number)), above, number };
    }
    written.number = number;
    return written.id;
  };
  return {
    properties(item: Item): string {
      if (item.kind === "ordered" && item.parents) {
        const id = multilevel(item, item.parents);
        active.set(String(item.level), { id, style: item.style });
        return `<w:numPr><w:ilvl w:val="${item.level}"/><w:numId w:val="${id}"/></w:numPr>`;
      }
      const bullet = item.kind === "bullet";
      const own = item.kind === "bullet" ? item.ownMarker : undefined;
      const usual =
        !own && item.style === (bullet ? bulletStyle(item.level) : orderedStyle(item.level));
      const key = !bullet
        ? String(item.level)
        : usual
          ? "bullet"
          : `bullet ${item.level} ${own ? `${own} ${item.marker}` : item.style}`;
      const number = item.kind === "bullet" ? 1 : shownNumber(item.style, item.number);
      let instance = active.get(key);
      if (
        instance === undefined ||
        (!bullet && (item.starts || number === 1 || instance.style !== item.style))
      ) {
        instance = { id: instances.length + 1, style: item.style };
        active.set(key, instance);
        const start = bullet ? "" : `<w:startOverride w:val="${number}"/>`;
        const level = usual ? "" : levelOf(item.style, item.level, number, item);
        const override =
          start + level && `<w:lvlOverride w:ilvl="${item.level}">${start}${level}</w:lvlOverride>`;
        instances.push(
          `<w:num w:numId="${instance.id}"><w:abstractNumId w:val="${bullet ? 1 : 0}"/>${override}</w:num>`,
        );
      }
      return `<w:numPr><w:ilvl w:val="${item.level}"/><w:numId w:val="${instance.id}"/></w:numPr>`;
    },
    xml: () =>
      instances.length
        ? definition(false) +
          definition(true) +
          (counted || written ? multilevelDefinition() : "") +
          instances.join("")
        : "",
  };
}
