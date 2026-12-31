// V5-IZVOZ: a work in document v5 in the two files of the Merlin package. What stands where is
// read back from the PDF. Every text is invented.
import { PDFPage } from "@cantoo/pdf-lib";
import { getDocumentProxy } from "unpdf";
import { describe, expect, it, vi } from "vitest";

import { merlinHr } from "../../../../locales/index.ts";
import type { VersionedDocument } from "../../../domain/index.ts";

import { renderWorkFiles, sha256Hex } from "./index.ts";

const LEFT = 56;
const RIGHT = 595.28 - 56;
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const text = (value: string, marks: string[] = []) => ({ type: "text", text: value, marks });
const paragraph = (n: number, children: object[], more: object = {}) => ({
  type: "paragraph",
  id: uuid(n),
  children,
  ...more,
});
const work = (nodes: object[], schemaVersion = 5) =>
  ({ schemaVersion, nodes, sources: [] }) as unknown as VersionedDocument;
const files = (document: VersionedDocument) =>
  renderWorkFiles({
    document,
    student: "",
    labels: merlinHr.exportLabels,
    citationStyle: "fpzg",
  });

type Line = { text: string; from: number; to: number };
/** The lines of the first page from the top, and the horizontal strokes drawn on it. */
async function page(pdf: Uint8Array): Promise<{ lines: Line[]; strokes: number }> {
  const first = await (await getDocumentProxy(Uint8Array.from(pdf))).getPage(1);
  const rows = new Map<number, Line>();
  for (const item of (await first.getTextContent()).items) {
    if (!("transform" in item) || item.str === "") continue;
    const [, , , , x, y] = item.transform as number[];
    const row = rows.get(Math.round(y!));
    const to = x! + item.width;
    rows.set(Math.round(y!), {
      text: (row?.text ?? "") + item.str,
      from: Math.min(row?.from ?? x!, x!),
      to: item.str.trim() === "" ? (row?.to ?? to) : Math.max(row?.to ?? to, to),
    });
  }
  // A stroked line is "S" in the content; the text of the page uses none.
  const content = await first.getOperatorList();
  const { OPS } = await import("unpdf/pdfjs");
  const strokes = content.fnArray.filter(
    (fn, i) =>
      fn === OPS.stroke || (fn === OPS.constructPath && content.argsArray[i]?.[0] === OPS.stroke),
  ).length;
  return {
    lines: [...rows].sort(([a], [b]) => b - a).map(([, line]) => line),
    strokes,
  };
}

const LONG = "Izmišljena rečenica o kompostu ponavlja se dok ne ispuni redak. ".repeat(5).trim();

describe("the PDF of a v5 work", () => {
  it("writes a long list from the highest start in bounded time", async () => {
    const styles = ["lowerLetterParen", "upperLetterDot", "lowerRomanDot", "decimalDot"];
    const items = Array.from({ length: 2000 }, (_, i) => ({
      type: "orderedItem",
      id: uuid(i + 1),
      start: i % 2 === 0 ? 32_767 : 780,
      listStyle: styles[i % 4],
      children: [text("stavka")],
    }));
    const begun = performance.now();
    const { pdf } = await files(work(items));
    expect(performance.now() - begun).toBeLessThan(5000);
    expect((await page(pdf)).lines[0]!.text).toBe("g) stavka");
  }, 20_000);

  it("aligns and indents its paragraphs", async () => {
    const { pdf } = await files(
      work([
        paragraph(1, [text("Bez oblika")]),
        paragraph(2, [text("Sredina")], { align: "center" }),
        paragraph(3, [text("Desno")], { align: "right" }),
        paragraph(4, [text("Uvučeno")], { indent: 2 }),
        paragraph(5, [text("Uvučeno desno")], { indent: 2, align: "right" }),
      ]),
    );
    const { lines } = await page(pdf);
    const of = (value: string) => lines.find((line) => line.text === value)!;
    expect(of("Bez oblika").from).toBeCloseTo(LEFT, 0);
    expect(of("Sredina").from - LEFT).toBeCloseTo(RIGHT - of("Sredina").to, 0);
    expect(of("Desno").to).toBeCloseTo(RIGHT, 0);
    expect(of("Uvučeno").from).toBeCloseTo(LEFT + 36, 0);
    expect(of("Uvučeno desno").to).toBeCloseTo(RIGHT, 0);
  });

  it("fills every line of a justified paragraph but the last, inside its indent", async () => {
    const { pdf } = await files(
      work([paragraph(1, [text(LONG)], { align: "justify", indent: 1 })]),
    );
    const { lines } = await page(pdf);
    expect(lines.length).toBeGreaterThan(2);
    for (const line of lines) expect(line.from).toBeCloseTo(LEFT + 18, 0);
    for (const line of lines.slice(0, -1)) expect(line.to).toBeCloseTo(RIGHT, 0);
    expect(lines.at(-1)!.to).toBeLessThan(RIGHT - 5);
    const read = lines.map((line) => line.text).join(" ");
    expect(read.replace(/\s+/gu, " ").trim()).toBe(LONG);
  });

  it("draws a line through struck text, one for each stretch, and none without it", async () => {
    const struck = await files(
      work([paragraph(1, [text("Ostaje "), text("ovo se briše", ["strike"]), text(" i ovo.")])]),
    );
    const { lines, strokes } = await page(struck.pdf);
    expect(strokes).toBe(1);
    expect(lines[0]!.text).toBe("Ostaje ovo se briše i ovo.");
    expect(Buffer.from(struck.docx).toString("utf8")).toContain("<w:strike/>");
    expect((await page((await files(work([paragraph(1, [text("Tekst")])]))).pdf)).strokes).toBe(0);
  });

  it("strikes every line of a long justified paragraph and lays out the paragraphs of a box", async () => {
    const { pdf } = await files(
      work([
        paragraph(1, [text(LONG, ["strike"])], { align: "justify" }),
        {
          type: "box",
          id: uuid(2),
          kind: "definition",
          children: [paragraph(3, [text("U okviru desno")], { align: "right" })],
        },
      ]),
    );
    const { lines, strokes } = await page(pdf);
    expect(strokes).toBeGreaterThanOrEqual(lines.length - 2);
    expect(lines.at(-1)!.text).toBe("U okviru desno");
    expect(lines.at(-1)!.to).toBeCloseTo(RIGHT, 0);
  });

  it("draws the line at the middle of small letters, from the first struck letter to the last", async () => {
    const drawn: { from: number; to: number; y: number }[] = [];
    const spy = vi.spyOn(PDFPage.prototype, "drawLine").mockImplementation(({ start, end }) => {
      drawn.push({ from: start.x, to: end.x, y: start.y });
    });
    try {
      await files(
        work([
          paragraph(1, [text("Ostaje "), text("ovo se briše", ["strike"])]),
          paragraph(2, [text(LONG, ["strike"])], { align: "justify" }),
        ]),
      );
    } finally {
      spy.mockRestore();
    }
    const plain = await files(
      work([
        paragraph(1, [text("Ostaje "), text("ovo se briše")]),
        paragraph(2, [text(LONG)], { align: "justify" }),
      ]),
    );
    const first = await (await getDocumentProxy(Uint8Array.from(plain.pdf))).getPage(1);
    const baselines = [
      ...new Set(
        (await first.getTextContent()).items.flatMap((item) =>
          "transform" in item && item.str.trim() !== "" ? [item.transform[5] as number] : [],
        ),
      ),
    ];
    expect(drawn).toHaveLength(baselines.length);
    // 11 points: small letters are about 6 points tall.
    drawn.forEach(({ y }, i) => {
      expect(y - baselines[i]!).toBeGreaterThan(2);
      expect(y - baselines[i]!).toBeLessThan(4);
    });
    const { lines } = await page(plain.pdf);
    expect(drawn[0]!.from).toBeGreaterThan(LEFT + 30);
    expect(drawn[0]!.to).toBeCloseTo(lines[0]!.to, 0);
    for (const line of drawn.slice(1, -1)) {
      expect(line.from).toBeCloseTo(LEFT, 0);
      expect(line.to).toBeCloseTo(RIGHT, 0);
    }
  });

  it("keeps a justified work about as small as the same work without it", async () => {
    const nodes = (more: object) =>
      Array.from({ length: 60 }, (_, i) => paragraph(i + 1, [text(LONG)], more));
    const [plain, justified] = [
      await files(work(nodes({}))),
      await files(work(nodes({ align: "justify" }))),
    ];
    expect(justified.pdf.length).toBeLessThan(plain.pdf.length * 1.6);
  });

  it("prints a finished and an open task, and the marker of the student", async () => {
    const item = (n: number, more: object) => ({
      type: "bulletItem",
      id: uuid(n),
      children: [text(`stavka ${n}`)],
      ...more,
    });
    const { pdf, docx } = await files(
      work([
        item(1, { checked: true }),
        item(2, { checked: false }),
        item(3, { marker: "✓" }),
        // A known limit of the contract: the font has no such character.
        item(4, { marker: "☒" }),
        item(5, {}),
      ]),
    );
    expect((await page(pdf)).lines.map((line) => line.text)).toEqual([
      "☑ stavka 1",
      "☐ stavka 2",
      "✓ stavka 3",
      "? stavka 4",
      "• stavka 5",
    ]);
    // Word has both boxes.
    expect(Buffer.from(docx).toString("utf8")).toContain('w:lvlText w:val="☒"');
  });

  it("starts a new line at a line break and does not stretch the one before it", async () => {
    const BREAK = { type: "hardBreak" };
    const { pdf, docx } = await files(
      work([
        paragraph(1, [text("Prvi"), BREAK, BREAK, text("treći")]),
        paragraph(2, [text(LONG), BREAK, text(LONG)], { align: "justify" }),
      ]),
    );
    const { lines } = await page(pdf);
    expect(lines.slice(0, 2).map((line) => line.text)).toEqual(["Prvi", "treći"]);
    const long = lines.slice(2);
    const half = long.length / 2;
    expect(long.slice(0, half).map((line) => line.text)).toEqual(
      long.slice(half).map((line) => line.text),
    );
    for (const last of [long[half - 1]!, long.at(-1)!]) expect(last.to).toBeLessThan(RIGHT - 5);
    for (const line of long.slice(0, half - 1)) expect(line.to).toBeCloseTo(RIGHT, 0);
    expect(Buffer.from(docx).toString("utf8")).toContain("<w:br/>");
  });

  it("aligns and indents a paragraph by its style, unless it says so itself", async () => {
    const STYLE = "77777777-7777-4777-8777-000000000001";
    const styled = {
      ...work([
        paragraph(1, [text("a")]),
        paragraph(2, [text("b")], { style: STYLE }),
        paragraph(3, [text("c")], { style: STYLE, align: "left", indent: 0 }),
      ]),
      paragraphStyles: [{ id: STYLE, name: "Istaknuto", align: "right", indent: 2 }],
    } as VersionedDocument;
    const { lines } = await page((await files(styled)).pdf);
    expect(lines[1]!.to).toBeCloseTo(RIGHT, 0);
    expect(lines[2]!.from).toBeCloseTo(lines[0]!.from, 1);
  });

  it("gives the same bytes for the same work", async () => {
    const document = work([paragraph(1, [text(LONG, ["strike"])], { align: "justify" })]);
    const [a, b] = [await files(document), await files(document)];
    expect(sha256Hex(a.pdf)).toBe(sha256Hex(b.pdf));
    expect(sha256Hex(a.docx)).toBe(sha256Hex(b.docx));
  });
});
