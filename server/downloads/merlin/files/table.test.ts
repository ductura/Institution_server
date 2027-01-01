// A table of the submitted work in the PDF of the Merlin package, read back from the file: where
// the words, the lines and the fills stand. Every text is invented.
import { getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../../locales/index.ts";
import { validateVersionedDocument } from "../../../domain/index.ts";

import { renderWorkFiles, sha256Hex } from "./index.ts";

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

  /** The lines of a page: where the upright ones stand, and the level ones by their height. */
  const linesOf = (page: Page) => {
    const near = (values: number[]) =>
      [...new Set(values.map((v) => Math.round(v)))].sort((a, b) => a - b);
    const level = page.rules.filter((rule) => rule.to - rule.x > 1);
    return {
      upright: near(page.rules.filter((rule) => rule.to - rule.x <= 1).map((rule) => rule.x)),
      level: near(level.map((rule) => rule.y)),
      from: Math.min(...level.map((rule) => rule.x)),
      to: Math.max(...level.map((rule) => rule.to)),
    };
  };

  it("has the lines of every row and column, as in the DOCX", async () => {
    const [page] = await pagesOf([table()]);
    const { upright, level, from, to } = linesOf(page!);
    expect(upright).toEqual([0, 1, 2, 3].map((c) => Math.round(LEFT + (c * TEXT_WIDTH) / 3)));
    expect(level).toHaveLength(4);
    const words = ["Veljača", "Siječanj", "Mjesec"].map((text) => word(page!, text).y);
    words.forEach((y, i) => {
      expect(level[i]).toBeLessThan(y);
      expect(level[i + 1]).toBeGreaterThan(y + 7);
    });
    expect(from).toBeCloseTo(LEFT, 0);
    expect(to).toBeCloseTo(LEFT + TEXT_WIDTH, 0);
  });

  it("without vertical lines keeps those of the rows, and the note stands above the source (v5 §2.25, §2.26)", async () => {
    const [page] = await pagesOf([
      table({ lineStyle: "noVertical", note: "* p < 0,05", source: "vlastita obrada" }),
    ]);
    const { upright, level } = linesOf(page!);
    expect(upright).toEqual([]);
    expect(level).toHaveLength(4);
    const note = word(page!, "* p < 0,05").y;
    expect(note).toBeLessThan(word(page!, "Veljača").y);
    expect(note).toBeGreaterThan(word(page!, "Izvor: vlastita obrada").y);
  });

  it("has no line inside a merged area", async () => {
    const [page] = await pagesOf([
      table({
        rows: [
          ["A", "B", "C"],
          ["spojeno", "", "c1"],
          ["", "", "c2"],
        ],
        merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 2 }],
      }),
    ]);
    const under = (y: number) =>
      page!.rules.filter((rule) => rule.to - rule.x > 1 && Math.round(rule.y) === y);
    const { level } = linesOf(page!);
    expect(level).toHaveLength(4);
    // The line between the last two rows runs under the third column only.
    expect(Math.min(...under(level[1]!).map((rule) => rule.x))).toBeCloseTo(
      LEFT + (2 * TEXT_WIDTH) / 3,
      0,
    );
    const second = Math.round(LEFT + TEXT_WIDTH / 3);
    const inside = page!.rules.filter(
      (rule) => rule.to - rule.x <= 1 && Math.round(rule.x) === second,
    );
    for (const rule of inside) expect(Math.round(rule.y)).toBeGreaterThanOrEqual(level[2]!);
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
      expect(Math.max(...heights)).toBeGreaterThan(heading.y + 7);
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

  it.each([0.45, 0.6, 0.8, 0.93, 0.99])(
    "keeps the caption with a row of %f of a page, wherever the table starts",
    async (share) => {
      const narrow = Array.from({ length: 8 }, () => "x");
      const count = Math.floor((share * 730) / 15);
      const long = Array.from({ length: count }, (_, i) => `rijec${i + 100}`).join(" ");
      for (const before of [0, 3, 20, 44]) {
        const pages = await pagesOf([
          ...Array.from({ length: before }, (_, i) => paragraph(i + 2, "Rečenica.")),
          table({
            title: "Prodaja",
            rows: [
              ["Naziv", ...narrow],
              [long, ...narrow],
            ],
          }),
        ]);
        const at = (text: string) =>
          pages.findIndex((page) => page.words.some((w) => w.text.includes(text)));
        expect(at("Prodaja"), `${before}`).toBe(at("Naziv"));
        expect(at("Prodaja"), `${before}`).toBe(at("rijec100"));
        for (const page of pages) for (const w of page.words) expect(w.y).toBeGreaterThan(LEFT);
        const read = pages.flatMap((page) => page.words.map((w) => w.text)).join(" ");
        expect(read.match(/rijec\d+/gu)).toHaveLength(count);
      }
    },
  );

  it("is read cell by cell, a merged one whole", async () => {
    const merged = Array.from({ length: 40 }, (_, i) => `spoj${i}`).join(" ");
    const [page] = await pagesOf([
      table({
        rows: [
          ["A", "B", "C"],
          [merged, "b1", "c1"],
          ["", "b2", "c2"],
          ["d", "e", "f"],
        ],
        merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 1 }],
      }),
    ]);
    const read = page!.words.map((w) => w.text.trim()).join(" ");
    expect(read).toBe(`Tablica 1. A B C ${merged} b1 c1 b2 c2 d e f`);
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

  it("leaves a work without a table as it was, byte for byte", async () => {
    // Taken before the tables were drawn (main dd4a421e). A change of these is a change of the
    // printing of submitted works.
    const text = "Izmišljena rečenica o kompostu koja ispunjava redak. ";
    const nodes = Array.from({ length: 60 }, (_, i) =>
      paragraph(i + 1, text.repeat(1 + (i % 4)).trim()),
    );
    const more = [
      { type: "pageBreak", id: uuid(900) },
      {
        type: "image",
        id: uuid(901),
        widthPercent: 50,
        align: "left",
        landscape: true,
        title: "Slika",
      },
      { type: "formula", id: uuid(902), tex: "a+b" },
    ];
    const hash = async (schemaVersion: number, of: object[]) => {
      const checked = validateVersionedDocument({ schemaVersion, sources: [], nodes: of });
      if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
      const { pdf } = await renderWorkFiles({
        document: checked.doc,
        student: "Izmišljena Studentica",
        labels: merlinHr.exportLabels,
        citationStyle: "apa",
      });
      return sha256Hex(pdf);
    };
    const before = "112bfa8522c89ca4e01b66027fcf4b732302a4dd0278335738b918c33160f015";
    expect(await hash(4, [...nodes, ...more])).toBe(before);
    expect(await hash(5, [...nodes, ...more])).toBe(before);
  });

  it("ends for a table with far more columns than fit", async () => {
    const pages = await pagesOf([table({ rows: [Array.from({ length: 400 }, () => "ab")] })]);
    expect(pages.length).toBeGreaterThan(0);
  });
});

it("renders v5 table width, centring, minimum row height and column alignment in the PDF", async () => {
  const [page] = await pagesOf([
    table({
      widthPercent: 60,
      align: "center",
      rowHeights: [0, 80, 0],
      columnAligns: ["left", "center", "right"],
    }),
  ]);
  const [plain] = await pagesOf([table()]);
  const horizontal = page!.rules.filter((rule) => rule.to - rule.x > 1);
  const from = Math.min(...horizontal.map((rule) => rule.x));
  const to = Math.max(...horizontal.map((rule) => rule.to));
  expect(from).toBeCloseTo(LEFT + TEXT_WIDTH * 0.2, 0);
  expect(to - from).toBeCloseTo(TEXT_WIDTH * 0.6, 0);
  const rowEdges = [...new Set(horizontal.map((rule) => Math.round(rule.y)))].sort((a, b) => b - a);
  expect(rowEdges[1]! - rowEdges[2]!).toBeGreaterThanOrEqual(79);
  expect(word(page!, "Udio").to).toBeCloseTo(word(page!, "40 %").to, 0);
  expect(word(page!, "Iznos").x + word(page!, "Iznos").to).toBeCloseTo(
    word(page!, "120").x + word(page!, "120").to,
    0,
  );
  expect(word(plain!, "Mjesec").text).toBe(word(page!, "Mjesec").text);
});

describe("where the text of a cell stands in the PDF (v5 §2.14, §2.15)", () => {
  const rowHeights = [0, 100, 100];

  it("in the middle or at the bottom of its row, the cell before the table", async () => {
    const [plain] = await pagesOf([table({ rowHeights })]);
    const [page] = await pagesOf([
      table({
        rowHeights,
        verticalAlign: "bottom",
        cellAligns: [
          { row: 1, column: 1, horizontal: "right", vertical: "center" },
          { row: 1, column: 2, vertical: "top" },
        ],
      }),
    ]);
    const down = (text: string) => word(plain!, text).y - word(page!, text).y;
    expect(down("Mjesec")).toBeCloseTo(0, 1);
    expect(down("40 %")).toBeCloseTo(0, 1);
    expect(down("Siječanj")).toBeGreaterThan(60);
    expect(down("120")).toBeCloseTo(down("Siječanj") / 2, 1);
    expect(down("60 %")).toBeCloseTo(down("Siječanj"), 1);
    expect(word(page!, "120").to).toBeCloseTo(LEFT + (2 * TEXT_WIDTH) / 3 - 4, 0);
    expect(page!.rules).toEqual(plain!.rules);
  });

  it("over the whole height of a merged area", async () => {
    const merged = {
      rows: [ROWS[0]!, ROWS[1]!, ["", "95", "60 %"]],
      rowHeights,
      merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 1 }],
    };
    const [plain] = await pagesOf([table(merged)]);
    const [page] = await pagesOf([
      table({ ...merged, cellAligns: [{ row: 1, column: 0, vertical: "bottom" }] }),
    ]);
    const [last] = await pagesOf([table({ ...merged, verticalAlign: "bottom" })]);
    expect(word(plain!, "Siječanj").y - word(page!, "Siječanj").y).toBeGreaterThan(160);
    expect(word(page!, "Siječanj").y).toBeCloseTo(word(last!, "95").y, 1);
  });

  it("keeps every line of a row that goes on over the pages inside the table", async () => {
    const words = Array.from({ length: 220 }, (_, i) => `r${i}`);
    const pages = await pagesOf([
      table({
        rows: [
          ["N", "B"],
          [words.join(" "), "kratko"],
        ],
        columnWidths: [10, 190],
        verticalAlign: "center",
      }),
    ]);
    expect(pages.length).toBeGreaterThan(1);
    const text = pages.flatMap((page) => page.words.map((w) => w.text)).join(" ");
    expect(text.split(/\s+/u).filter((w) => /^r\d/u.test(w))).toEqual(words);
    for (const page of pages) {
      const edges = page.rules.map((rule) => rule.y);
      const inside = page.words.filter((w) => /^(r\d|kratko)/u.test(w.text));
      expect(Math.min(...inside.map((w) => w.y))).toBeGreaterThan(Math.min(...edges));
      expect(Math.max(...inside.map((w) => w.y))).toBeLessThan(Math.max(...edges));
    }
  });
});
