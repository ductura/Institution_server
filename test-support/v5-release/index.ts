// A synthetic document used by independent v5 release gates across all export paths.
import { canonicalizeJcs } from "../../server/domain/index.ts";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const text = (value: string, marks: string[] = []) => ({ type: "text", text: value, marks });

const table = {
  type: "table",
  id: id(30),
  rows: [
    ["V5CELLHEADER", "V5COLUMNHEADER"],
    ["V5CELLVALUE", "V5COLUMNVALUE"],
  ],
  header: true,
  stripes: false,
  landscape: false,
  columnWidths: [40, 160],
};

export const V5_TABLE_LOOK = {
  widthPercent: 60,
  align: "center",
  rowHeights: [0, 24],
  columnAligns: ["left", "right"],
};

export function v5ReleaseDocument(tableLook = true) {
  return {
    schemaVersion: 5,
    sources: [],
    nodes: [
      ...["left", "center", "right", "justify"].map((align, index) => ({
        type: "paragraph",
        id: id(index + 1),
        align,
        indent: index === 3 ? 5 : 0,
        children: [text(`V5PARAGRAPH${index}END`, index === 2 ? ["strike"] : [])],
      })),
      ...["bulletItem", "orderedItem"].flatMap((type, kind) =>
        Array.from({ length: 9 }, (_, level) => ({
          type,
          id: id(5 + kind * 9 + level),
          level,
          children: [text(`V5LIST${kind}LEVEL${level}END`)],
        })),
      ),
      { ...table, ...(tableLook ? V5_TABLE_LOOK : {}) },
    ],
  };
}

export const V5_RELEASE_BODY = canonicalizeJcs(v5ReleaseDocument());
export const V4_RELEASE_BODY = canonicalizeJcs({
  schemaVersion: 4,
  sources: [],
  nodes: [{ type: "paragraph", id: id(99), children: [text("V4LEGACYEND")] }],
});
export const V5_RELEASE_TOKENS = [
  ...Array.from({ length: 4 }, (_, n) => `V5PARAGRAPH${n}END`),
  ...Array.from({ length: 18 }, (_, n) => `V5LIST${Math.floor(n / 9)}LEVEL${n % 9}END`),
  ...table.rows.flat(),
];
