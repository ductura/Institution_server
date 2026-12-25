import { LIST_LEVELS } from "../../domain/index.ts";
import type { ExportBlock } from "./model.ts";

type Item = Extract<ExportBlock, { kind: "bullet" | "ordered" }>;

function definition(bullet: boolean): string {
  const levels = Array.from({ length: LIST_LEVELS }, (_, i) => {
    const format = bullet ? "bullet" : ["decimal", "lowerLetter", "lowerRoman"][i % 3];
    const marker = bullet ? ["•", "◦", "▪"][i % 3] : `%${i + 1}${i % 3 === 1 ? ")" : "."}`;
    const left = 567 + 360 * i;
    return `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${marker}"/><w:lvlJc w:val="left"/><w:pPr><w:tabs><w:tab w:val="num" w:pos="${left}"/></w:tabs><w:ind w:left="${left}" w:hanging="283"/></w:pPr></w:lvl>`;
  });
  return `<w:abstractNum w:abstractNumId="${bullet ? 1 : 0}"><w:multiLevelType w:val="multilevel"/>${levels.join("")}</w:abstractNum>`;
}

// Allocate one instance per restarted counter so skipped levels need no synthetic items.
export function createNumbering() {
  const instances: string[] = [];
  const active = new Map<number, number>();
  return {
    properties(item: Item): string {
      const bullet = item.kind === "bullet";
      const key = bullet ? -1 : item.level;
      let id = active.get(key);
      if (id === undefined || (!bullet && item.number === 1)) {
        id = instances.length + 1;
        active.set(key, id);
        const restart = bullet
          ? ""
          : `<w:lvlOverride w:ilvl="${item.level}"><w:startOverride w:val="1"/></w:lvlOverride>`;
        instances.push(
          `<w:num w:numId="${id}"><w:abstractNumId w:val="${bullet ? 1 : 0}"/>${restart}</w:num>`,
        );
      }
      return `<w:pPr><w:numPr><w:ilvl w:val="${item.level}"/><w:numId w:val="${id}"/></w:numPr></w:pPr>`;
    },
    xml: () => (instances.length ? definition(false) + definition(true) + instances.join("") : ""),
  };
}
