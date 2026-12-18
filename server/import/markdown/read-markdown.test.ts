// UVOZ-TEX-MD-SRV: the Markdown reader. Invented text only.
import { describe, expect, it } from "vitest";

import { IMPORT_READ_LIMITS, resolveImportReadLimits } from "../../contracts/index.ts";
import {
  validateDocumentV4,
  type DocumentNodeV4,
  type DocumentSource,
} from "../../domain/index.ts";
import { counterUuid, enc, SOURCE_KEY } from "../../../test-support/text-import/index.ts";

import { readMarkdown } from "./read-markdown.ts";

const limits = IMPORT_READ_LIMITS;
function read(text: string, sources?: ReadonlyMap<string, DocumentSource>) {
  const result = readMarkdown(enc(text), limits, {
    uuid: counterUuid(),
    ...(sources ? { sources } : {}),
  });
  if (!result.ok) throw new Error(`refused: ${result.code}`);
  expect(validateDocumentV4(result.content).ok).toBe(true);
  return result;
}
const types = (nodes: DocumentNodeV4[]) => nodes.map((node) => node.type);

describe("readMarkdown", () => {
  it("reads headings, paragraphs with marks, lists and quotes", () => {
    const result = read(
      "# Naslov\n\nTekst **podebljan** i *kurziv* i [veza](https://primjer.invalid/a).\n\n- jedan\n  1. dva\n\n> citat\n",
    );
    expect(types(result.content.nodes)).toEqual([
      "heading",
      "paragraph",
      "bulletItem",
      "orderedItem",
      "quote",
    ]);
    const paragraph = result.content.nodes[1] as Extract<DocumentNodeV4, { type: "paragraph" }>;
    const bold = paragraph.children.find((c) => c.type === "text" && c.text === "podebljan");
    expect(bold).toMatchObject({ marks: ["bold", "imported"] });
    const link = paragraph.children.find((c) => c.type === "text" && c.text === "veza");
    expect(link).toMatchObject({
      marks: [{ type: "link", href: "https://primjer.invalid/a" }, "imported"],
    });
    expect(result.content.nodes[3]).toMatchObject({ type: "orderedItem", level: 1 });
  });

  it("reads inline and block formulas with the characters { } \\ ~ intact", () => {
    const tex = String.raw`\mathcal{A}\setminus\{x\} \sim y`;
    const result = read(`Prije $${tex}$ poslije.\n\n$$\n\\frac{a}{b} = c\n$$\n`);
    const [first, second] = result.content.nodes;
    expect((first as { children: unknown[] }).children).toContainEqual({
      type: "inlineFormula",
      tex,
    });
    expect(second).toMatchObject({ type: "formula", tex: String.raw`\frac{a}{b} = c` });
    expect(result.omitted).toEqual([]);
  });

  it("reads a table with its header row", () => {
    const result = read("| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |\n");
    expect(result.content.nodes[0]).toMatchObject({
      type: "table",
      header: true,
      rows: [
        ["a", "b"],
        ["1", "2"],
        ["3", "4"],
      ],
    });
  });

  it("keeps a picture's place and counts it as omitted; the address is never fetched", () => {
    const result = read(
      "![Slika jedan](http://primjer.invalid/slika.png)\n\nTekst ![mala](x.png) kraj.\n",
    );
    expect(result.content.nodes[0]).toMatchObject({ type: "image", title: "Slika jedan" });
    expect(result.omitted).toEqual([{ omittedKind: "image", count: 2 }]);
    expect(JSON.stringify(result.content)).not.toContain("slika.png");
  });

  it("reads footnotes and turns citations into citations of the work's sources", () => {
    const sources = new Map([["kljuc", SOURCE_KEY]]);
    const result = read(
      "Tvrdnja [@kljuc, str. 3] i [@nepoznat][^1].\n\n[^1]: Napomena uz tvrdnju.\n",
      sources,
    );
    const paragraph = result.content.nodes[0] as { children: Record<string, unknown>[] };
    expect(paragraph.children).toContainEqual({
      type: "citation",
      sourceId: SOURCE_KEY.id,
      locator: "str. 3",
    });
    expect(paragraph.children).toContainEqual({ type: "footnote", text: "Napomena uz tvrdnju." });
    expect(result.unresolvedCitations).toEqual(["nepoznat"]);
    expect(result.content.sources).toEqual([SOURCE_KEY]);
  });

  it("reads code blocks with a known language and counts raw HTML as ignored", () => {
    const result = read("```py\nx = 1\n```\n\n<div>html</div>\n\n---\n\nKraj\n");
    expect(result.content.nodes[0]).toMatchObject({ type: "codeBlock", language: "python" });
    expect(result.ignored).toBe(2);
  });

  it("gives the same bytes for the same file", () => {
    const text = "# A\n\nTekst $x$.\n\n| a |\n|---|\n| b |\n";
    expect(read(text).contentCanonical).toBe(read(text).contentCanonical);
  });

  it("round trip: every row of a large table survives, nothing is cut", () => {
    const rows = Array.from({ length: 300 }, (_, i) => `| r${i} | ${"x".repeat(10)} |`);
    const result = read(`| a | b |\n|---|---|\n${rows.join("\n")}\n`);
    const table = result.content.nodes[0] as Extract<DocumentNodeV4, { type: "table" }>;
    expect(table.rows).toHaveLength(301);
    expect(table.rows[300]![0]).toBe("r299");
  });

  it("reads a table too large for v4 as lines and counts it", () => {
    const wide = `| ${Array.from({ length: 4 }, () => "y".repeat(1001)).join(" | ")} |`;
    const result = read(`| a | b | c | d |\n|---|---|---|---|\n${wide}\n`);
    expect(result.omitted).toEqual([{ omittedKind: "table", count: 1 }]);
    expect(types(result.content.nodes).every((type) => type === "paragraph")).toBe(true);
  });

  it("a heading takes no atom: its formula stays as text and is counted", () => {
    const result = read("## Naslov $x$\n");
    expect(result.content.nodes[0]).toMatchObject({ type: "heading", level: 2 });
    expect(result.omitted).toEqual([{ omittedKind: "equation", count: 1 }]);
  });

  it.each([
    ["empty file", new Uint8Array(0), "FILE_EMPTY"],
    ["blank file", enc("  \n\n"), "FILE_EMPTY"],
    ["a ZIP container", Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 1, 2]), "FORMAT_NOT_ALLOWED"],
    ["a PDF", enc("%PDF-1.7\nx"), "FORMAT_NOT_ALLOWED"],
    ["a NUL byte", Uint8Array.from([0x61, 0, 0x62]), "FORMAT_NOT_ALLOWED"],
    ["text that is not UTF-8", Uint8Array.from([0x61, 0xff, 0xfe, 0x62]), "FORMAT_NOT_ALLOWED"],
  ])("refuses %s with the code of the contract", (_name, bytes, code) => {
    expect(readMarkdown(bytes, limits)).toEqual({ ok: false, code });
  });

  it("refuses a file above the tightened input limit", () => {
    const tight = resolveImportReadLimits({ maxInputBytes: 10 })!;
    expect(readMarkdown(enc("# a long enough line"), tight)).toEqual({
      ok: false,
      code: "FILE_TOO_LARGE",
    });
  });

  it("refuses content above the segment bound instead of cutting it", () => {
    // Short blocks fit the input limit but their envelopes do not fit one segment.
    const big = readMarkdown(enc("a\n\n".repeat(200_000)), limits);
    expect(big).toEqual({ ok: false, code: "CONTENT_TOO_LARGE" });
  }, 60_000);

  it("refuses absurdly nested quotes", () => {
    const deep = `${"> ".repeat(500)}x\n`;
    expect(readMarkdown(enc(deep), limits)).toEqual({ ok: false, code: "CONTENT_TOO_LARGE" });
  });

  it("drops a BOM and reads Windows line ends", () => {
    const result = read("\ufeff# A\r\n\r\ntext\r\n");
    expect(types(result.content.nodes)).toEqual(["heading", "paragraph"]);
  });
});
