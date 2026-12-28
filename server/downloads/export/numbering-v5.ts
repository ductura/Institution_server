import { LIST_LEVELS } from "../../domain/index.ts";
import {
  BULLET_MARKERS,
  bulletStyle,
  orderedStyle,
  shownNumber,
  type ExportBlock,
} from "./model.ts";

type Item = Extract<ExportBlock, { kind: "bullet" | "ordered" }>;

/** Word's format of each style and its text: what stands after a number, or the bullet. */
const FORMATS: Readonly<Record<Item["style"], readonly [format: string, text: string]>> = {
  decimalDot: ["decimal", "."],
  decimalParen: ["decimal", ")"],
  lowerLetterParen: ["lowerLetter", ")"],
  upperLetterDot: ["upperLetter", "."],
  lowerRomanDot: ["lowerRoman", "."],
  upperRomanDot: ["upperRoman", "."],
  disc: ["bullet", BULLET_MARKERS.disc],
  circle: ["bullet", BULLET_MARKERS.circle],
  square: ["bullet", BULLET_MARKERS.square],
  dash: ["bullet", BULLET_MARKERS.dash],
};

function levelOf(style: Item["style"], level: number, start = 1) {
  const [format, text] = FORMATS[style];
  const marker = format === "bullet" ? text : `%${level + 1}${text}`;
  const left = 567 + 360 * level;
  return `<w:lvl w:ilvl="${level}"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${marker}"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="${left}"/></w:tabs><w:ind w:left="${left}" w:hanging="283"/></w:pPr></w:lvl>`;
}

function definition(bullet: boolean): string {
  const levels = Array.from({ length: LIST_LEVELS }, (_, i) =>
    levelOf(bullet ? bulletStyle(i) : orderedStyle(i), i),
  );
  return `<w:abstractNum w:abstractNumId="${bullet ? 1 : 0}"><w:multiLevelType w:val="multilevel"/>${levels.join("")}</w:abstractNum>`;
}

// Allocate one instance per restarted counter so skipped levels need no synthetic items. An
// item with a marker of its own needs an instance that writes its level again; a counter
// that goes on in another marker goes on from its number. Where the shown number begins
// again, so does the instance, so Word never counts further than the other exports.
export function createNumbering() {
  const instances: string[] = [];
  const active = new Map<string, { readonly id: number; readonly style: Item["style"] }>();
  return {
    properties(item: Item): string {
      const bullet = item.kind === "bullet";
      const usual = item.style === (bullet ? bulletStyle(item.level) : orderedStyle(item.level));
      const key = !bullet
        ? String(item.level)
        : usual
          ? "bullet"
          : `bullet ${item.level} ${item.style}`;
      const number = item.kind === "bullet" ? 1 : shownNumber(item.style, item.number);
      let instance = active.get(key);
      if (
        instance === undefined ||
        (!bullet && (item.starts || number === 1 || instance.style !== item.style))
      ) {
        instance = { id: instances.length + 1, style: item.style };
        active.set(key, instance);
        const start = bullet ? "" : `<w:startOverride w:val="${number}"/>`;
        const level = usual ? "" : levelOf(item.style, item.level, number);
        const override =
          start + level && `<w:lvlOverride w:ilvl="${item.level}">${start}${level}</w:lvlOverride>`;
        instances.push(
          `<w:num w:numId="${instance.id}"><w:abstractNumId w:val="${bullet ? 1 : 0}"/>${override}</w:num>`,
        );
      }
      return `<w:pPr><w:numPr><w:ilvl w:val="${item.level}"/><w:numId w:val="${instance.id}"/></w:numPr></w:pPr>`;
    },
    xml: () => (instances.length ? definition(false) + definition(true) + instances.join("") : ""),
  };
}
