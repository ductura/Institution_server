// A table of the submitted work in the PDF of the Merlin package, read back from the file: where
// the words, the lines and the fills stand. Every text is invented.
import { getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../../locales/index.ts";
import { validateVersionedDocument } from "../../../domain/index.ts";

import { renderWorkFiles } from "./index.ts";

const LEFT = 56;
const TEXT_WIDTH = 595.28 - 2 * LEFT;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ROWS = [
  ["Mjesec", "Iznos", "Udio"],
  ["Siječanj", "120", "40 %"],
  ["Veljača", "95", "60 %"],
];
const table = (more: object = {}, n = 1) => ({
  type: "table",
  id: uuid(n),
  rows: ROWS,
  header: true,
  stripes: false,
  landscape: false,
  ...more,
});
const paragraph = (n: number, text: string) => ({
  type: "paragraph",
  id: uuid(n),
  children: [{ type: "text", text, marks: [] }],
});

type Word = { text: string; x: number; y: number; to: number; size: number };
type Page = {
  width: number;
  height: number;
  words: Word[];
  rules: { x: number; to: number; y: number }[];
  fills: number;
};

async function pagesOf(nodes: object[], schemaVersion = 5): Promise<Page[]> {
  const checked = validateVersionedDocument({ schemaVersion, sources: [], nodes });
  if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
  const { pdf } = await renderWorkFiles({
    document: checked.doc,
    student: "",
    labels: merlinHr.exportLabels,
    citationStyle: "fpzg",
  });
  const { OPS } = await import("unpdf/pdfjs");
  const file = await getDocumentProxy(Uint8Array.from(pdf));
  const pages: Page[] = [];
  for (let n = 1; n <= file.numPages; n += 1) {
    const page = await file.getPage(n);
    const words = (await page.getTextContent()).items.flatMap((item) => {
      if (!("transform" in item) || item.str.trim() === "") return [];
      const [size, , , , x, y] = item.transform as number[];
      return [{ text: item.str, x: x!, y: y!, to: x! + item.width, size: size! }];
    });
    const content = await page.getOperatorList();
    const rules: Page["rules"] = [];
    let fills = 0;
    content.fnArray.forEach((fn, i) => {
      if (fn !== OPS.constructPath) return;
      const [kind, , box] = content.argsArray[i] as [number, unknown, ArrayLike<number>];
      if (kind === OPS.stroke) rules.push({ x: box[0]!, y: box[1]!, to: box[2]! });
      else fills += 1;
    });
    const [, , width, height] = page.view as number[];
    pages.push({ width: width!, height: height!, words, rules, fills });
  }
  return pages;
}
const word = (page: Page, text: string) => {
  const found = page.words.filter((w) => w.text === text);
  if (found.length !== 1) throw new Error(`${found.length} x ${text}`);
  return found[0]!;
};

describe("a table in the PDF of the Merlin package", () => {
  it.each([4, 5])(
    "stands in columns, with its caption above and its source below: v%i",
    async (version) => {
      const [page] = await pagesOf(
        [table({ title: "Prodaja", source: "vlastita obrada" })],
        version,
      );
      const columns = [0, 1, 2].map((c) => ROWS.map((row) => word(page!, row[c]!)));
      columns.forEach((cells, c) => {
        for (const cell of cells) expect(cell.x).toBeCloseTo(LEFT + (c * TEXT_WIDTH) / 3 + 4, 0);
      });
      const rows = [0, 1, 2].map((r) => ROWS[r]!.map((text) => word(page!, text).y));
      for (const row of rows) expect(new Set(row).size).toBe(1);
      expect(rows[0]![0]).toBeGreaterThan(rows[1]![0]!);
      expect(word(page!, "Tablica 1. Prodaja").y).toBeGreaterThan(rows[0]![0]!);
      expect(page!.words.at(-1)!.text).toContain("vlastita obrada");
      expect(page!.words.at(-1)!.y).toBeLessThan(rows[2]![0]!);
      expect(page!.words.map((w) => w.text).join("")).not.toContain("|");
    },
  );

  it("has a line above, one under the heading row and one below, across the whole table", async () => {
    const [page] = await pagesOf([table()]);
    const heights = [...new Set(page!.rules.map(({ y }) => Math.round(y)))].sort((a, b) => b - a);
    expect(heights).toHaveLength(3);
    const [heading, last] = [word(page!, "Mjesec").y, word(page!, "Veljača").y];
    expect(heights[0]).toBeGreaterThan(heading + 7);
    expect(heights[1]).toBeLessThan(heading);
    expect(heights[1]).toBeGreaterThan(word(page!, "Siječanj").y + 7);
    expect(heights[2]).toBeLessThan(last);
    for (const y of heights) {
      const at = page!.rules.filter((rule) => Math.round(rule.y) === y);
      expect(Math.min(...at.map((rule) => rule.x))).toBeCloseTo(LEFT, 0);
      expect(Math.max(...at.map((rule) => rule.to))).toBeCloseTo(LEFT + TEXT_WIDTH, 0);
    }
    const plain = await pagesOf([table({ header: false })]);
    expect(new Set(plain[0]!.rules.map(({ y }) => Math.round(y))).size).toBe(2);
  });

  it("takes the widths of its columns", async () => {
    const [page] = await pagesOf([table({ columnWidths: [60, 90, 150] })]);
    expect(word(page!, "Iznos").x).toBeCloseTo(LEFT + TEXT_WIDTH * 0.2 + 4, 0);
    expect(word(page!, "Udio").x).toBeCloseTo(LEFT + TEXT_WIDTH * 0.5 + 4, 0);
  });

  it("paints the heading row, the stripes and a cell", async () => {
    const [page] = await pagesOf([
      table({
        stripes: true,
        headerFill: "#dddddd",
        cellFills: [{ row: 1, column: 0, color: "#ffeeaa" }],
      }),
    ]);
    // Three cells of the heading row, one cell of its own, three cells of the second body row.
    expect(page!.fills).toBe(7);
  });

  it("goes on over the pages with its heading row, every row once and none over the margin", async () => {
    const body = Array.from({ length: 90 }, (_, i) => [`redak-${i + 1}`, `${i + 1}.`, "x"]);
    const pages = await pagesOf([table({ rows: [ROWS[0], ...body], source: "izmišljeno" })]);
    expect(pages.length).toBeGreaterThan(2);
    for (const page of pages) {
      const heading = word(page, "Mjesec");
      expect(page.words.filter((w) => w.text.startsWith("redak-")).length).toBeGreaterThan(0);
      for (const w of page.words) expect(w.y).toBeGreaterThan(LEFT);
      const heights = page.rules.map(({ y }) => y);
      expect(Math.max(...heights)).toBeGreaterThan(heading.y);
      expect(Math.min(...heights)).toBeLessThan(
        Math.min(...page.words.filter((w) => w.text.startsWith("redak-")).map((w) => w.y)),
      );
    }
    const written = pages.flatMap((page) =>
      page.words.map((w) => w.text).filter((text) => text.startsWith("redak-")),
    );
    expect(written).toEqual(body.map(([name]) => name));
  });

  it("does not leave the caption, or the caption and the heading row, alone at the end of a page", async () => {
    for (let lines = 36; lines <= 48; lines += 1) {
      const pages = await pagesOf([
        ...Array.from({ length: Math.floor(lines) }, (_, i) => paragraph(i + 2, "Rečenica.")),
        table({ title: "Prodaja" }),
      ]);
      const at = (text: string) => pages.findIndex((p) => p.words.some((w) => w.text === text));
      expect(at("Tablica 1. Prodaja"), `${lines}`).toBe(at("Siječanj"));
      expect(at("Mjesec"), `${lines}`).toBe(at("Siječanj"));
      expect(pages.flatMap((p) => p.words).filter((w) => w.text === "Mjesec").length).toBeLessThan(
        3,
      );
    }
  });

  it("writes the whole text of a row taller than a page", async () => {
    const words = Array.from({ length: 160 }, (_, i) => `r${i}`);
    const long = words.join(" ");
    const narrow = Array.from({ length: 8 }, () => "x");
    const pages = await pagesOf([
      table({
        rows: [
          ["Naziv", ...narrow],
          [long, ...narrow],
          ["zadnji", ...narrow],
        ],
      }),
    ]);
    expect(pages.length).toBeGreaterThan(1);
    const read = pages
      .flatMap((page) => page.words.map((w) => w.text))
      .join(" ")
      .split(/\s+/u);
    expect(read.filter((text) => /^r\d+$/u.test(text))).toEqual(words);
    for (const page of pages) for (const w of page.words) expect(w.y).toBeGreaterThan(LEFT);
  });

  it("keeps the text of a merged area whole and inside it", async () => {
    const text = Array.from({ length: 40 }, (_, i) => `spoj${i}`).join(" ");
    const [page] = await pagesOf([
      table({
        rows: [
          ["A", "B", "C"],
          [text, "b1", "c1"],
          ["", "b2", "c2"],
          ["d", "e", "f"],
        ],
        merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 1 }],
      }),
    ]);
    const lines = page!.words.filter((w) => w.text.includes("spoj"));
    expect(lines.map((w) => w.text.trim()).join(" ")).toBe(text);
    for (const line of lines) {
      expect(line.to).toBeLessThanOrEqual(LEFT + TEXT_WIDTH / 3);
      expect(line.y).toBeGreaterThan(word(page!, "d").y + 7);
    }
  });

  it("makes the text smaller before it splits a word", async () => {
    const wide = Array.from({ length: 9 }, () => "Zadovoljstvo");
    const [page] = await pagesOf([table({ rows: [wide, wide.map(() => "1")] })]);
    const cells = page!.words.filter((w) => w.text === "Zadovoljstvo");
    expect(cells).toHaveLength(9);
    expect(cells[0]!.size).toBeLessThan(11);
    expect(cells[0]!.size).toBeGreaterThanOrEqual(7);
  });

  it("stands on a landscape page of its own when the student asked for it", async () => {
    const pages = await pagesOf([
      paragraph(2, "Prije."),
      table({ landscape: true }),
      paragraph(3, "Poslije."),
    ]);
    expect(pages.map(({ width, height }) => width > height)).toEqual([false, true, false]);
    expect(word(pages[1]!, "Udio").x).toBeCloseTo(LEFT + ((841.89 - 2 * LEFT) * 2) / 3 + 4, 0);
    expect(word(pages[2]!, "Poslije.").x).toBeCloseTo(LEFT, 0);
  });

  it("ends for a table with far more columns than fit", async () => {
    const pages = await pagesOf([table({ rows: [Array.from({ length: 400 }, () => "ab")] })]);
    expect(pages.length).toBeGreaterThan(0);
  });
});
