import { freezeWorkSnapshot, renderWorkDocx, renderWorkDocxWithImages } from "./work-docx.ts";
import { renderWorkOdt } from "./work-odt.ts";
import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import {
  MAX_LIST_START,
  newNodeId,
  ORDERED_LIST_STYLES,
  type CanonicalDocumentV4,
  type CanonicalDocumentV5,
  type NodeId,
} from "../../domain/index.ts";
import { A4_PAGE, xmlEscape } from "./docx.ts";
import { pageSetupOf } from "./faculty-page.ts";
import type { FacultyFormat, FacultyRule } from "../../domain/index.ts";
import { buildExportModel, renderDocx, type ExportCover, type ExportLabels } from "./index.ts";
import { orderedMarker } from "./model.ts";

const LABELS: ExportLabels = {
  listing: "Listing",
  codeRoles: { output: "Izlaz", before: "Prije", after: "Poslije" },
  codeLines: "redci",
  table: "Table",
  image: "Figure",
  source: "Source:",
  imageUnavailable: "Image unavailable.",
  license: "License:",
  music: { abc: "Notni zapis (ABC)", musicxml: "Notni zapis (MusicXML)" },
  citations: merlinHr.exportLabels.citations,
  literature: merlinHr.exportLabels.literature,
  boxes: {
    definition: "Def",
    theorem: "Thm",
    lemma: "Lem",
    corollary: "Cor",
    example: "Ex",
    remark: "Rem",
    proof: "Proof",
  },
};
const COVER: ExportCover = {
  institution: "Izmisljeno sveuciliste",
  unit: "Izmisljeni fakultet",
  workType: "Seminarski rad",
  student: "Demo Student",
  mentor: "Demo Mentor",
  place: "Grad",
  date: "studeni 2026.",
};
const id = (n: number): NodeId =>
  newNodeId(() => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);
const t = (
  text: string,
  marks: CanonicalDocumentV4["nodes"] extends never ? never : unknown[] = [],
) => ({ type: "text" as const, text, marks: marks as never });

const DOC: CanonicalDocumentV4 = {
  schemaVersion: 4,
  sources: [],
  nodes: [
    { type: "heading", id: id(1), level: 1, children: [t('Kompost <1> & "gradovi"')] },
    {
      type: "paragraph",
      id: id(2),
      children: [
        t("a "),
        t("b", ["bold", "sup"]),
        t(" c", [{ type: "link", href: "https://primjer.hr/?a=1&b=2" }]),
      ],
    },
    { type: "heading", id: id(3), level: 2, children: [t("Podnaslov")] },
    { type: "codeBlock", id: id(4), caption: "Prosjek", children: [t("x = 1\ny = 2")] },
    { type: "codeBlock", id: id(5), children: [t("z")] },
    {
      type: "box",
      id: id(6),
      kind: "theorem",
      children: [{ type: "paragraph", id: id(7), children: [t("T")] }],
    },
    {
      type: "box",
      id: id(8),
      kind: "proof",
      children: [{ type: "paragraph", id: id(9), children: [t("P")] }],
    },
    { type: "formula", id: id(10), tex: "x^{2}" },
    { type: "pageBreak", id: id(11) },
    { type: "heading", id: id(12), level: 1, children: [t("Drugo")] },
  ],
};

describe("numbered list (contract v4 §2.2)", () => {
  const items: CanonicalDocumentV4 = {
    schemaVersion: 4,
    sources: [],
    nodes: [
      { type: "orderedItem", id: id(21), children: [t("a")] },
      { type: "orderedItem", id: id(22), children: [t("b")] },
      { type: "paragraph", id: id(23), children: [t("p")] },
      { type: "orderedItem", id: id(24), children: [t("c")] },
    ],
  };

  it("numbers each run of items from 1 and a block between breaks the run", () => {
    const kinds = buildExportModel(items, LABELS, { kind: "legacy" }).blocks.map((block) =>
      block.kind === "ordered" ? block.number : block.kind,
    );
    expect(kinds).toEqual([1, 2, "paragraph", 1]);
  });
});

describe("list levels (contract v4 §2.3)", () => {
  const item = (type: "bulletItem" | "orderedItem", n: number, level?: 0 | 1 | 2) => ({
    type,
    id: id(n),
    ...(level === undefined ? {} : { level }),
    children: [t(`s${n}`)],
  });
  const levels: CanonicalDocumentV4 = {
    schemaVersion: 4,
    sources: [],
    nodes: [
      item("orderedItem", 31),
      item("orderedItem", 32, 1),
      item("orderedItem", 33, 1),
      item("orderedItem", 34, 2),
      item("orderedItem", 35, 0),
      item("orderedItem", 36, 1),
      item("bulletItem", 37),
      item("bulletItem", 38, 1),
      item("bulletItem", 39, 2),
      item("orderedItem", 40, 1),
    ],
  };

  it("numbers each level as the editor does and restarts the deeper levels", () => {
    const markers = buildExportModel(levels, LABELS, { kind: "legacy" }).blocks.map((block) =>
      block.kind === "ordered" || block.kind === "bullet" ? `${block.level}:${block.marker}` : "",
    );
    expect(markers).toEqual([
      "0:1.",
      "1:a)",
      "1:b)",
      "2:i.",
      "0:2.",
      "1:a)",
      "0:•",
      "1:◦",
      "2:▪",
      // A bullet broke the numbered run: the next item starts again.
      "1:a)",
    ]);
  });

  it("counts letters and roman numerals past the first few", () => {
    expect([1, 26, 27, 28].map((n) => orderedMarker(1, n))).toEqual(["a)", "z)", "aa)", "bb)"]);
    expect([1, 4, 9, 14, 40].map((n) => orderedMarker(2, n))).toEqual([
      "i.",
      "iv.",
      "ix.",
      "xiv.",
      "xl.",
    ]);
  });

  it("indents each level one step further in the DOCX", () => {
    const xml = entries(
      renderDocx(buildExportModel(levels, LABELS, { kind: "legacy" }), COVER),
    ).get("word/document.xml")!;
    expect(xml).toContain('<w:ind w:left="567" w:hanging="283"/>');
    expect(xml).toContain('<w:ind w:left="927" w:hanging="283"/>');
    expect(xml).toContain('<w:ind w:left="1287" w:hanging="283"/>');
    expect(xml).toContain("i. </w:t>");
    expect(xml).toContain("◦ </w:t>");
  });
});

function entries(zip: Uint8Array): Map<string, string> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const out = new Map<string, string>();
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    const crc = view.getUint32(at + 14, true);
    const size = view.getUint32(at + 22, true);
    const nameLen = view.getUint16(at + 26, true);
    const name = new TextDecoder().decode(zip.subarray(at + 30, at + 30 + nameLen));
    const data = zip.subarray(at + 30 + nameLen, at + 30 + nameLen + size);
    expect(crc32(data)).toBe(crc);
    out.set(name, new TextDecoder().decode(data));
    at += 30 + nameLen + size;
  }
  expect(view.getUint32(at, true)).toBe(0x02014b50);
  return out;
}

describe("buildExportModel", () => {
  const model = buildExportModel(DOC, LABELS, { kind: "legacy" });
  it("derives title and numbers by kind", () => {
    expect(model.title).toBe('Kompost <1> & "gradovi"');
    expect(
      model.blocks.filter((b) => b.kind === "heading").map((b) => (b as { number: string }).number),
    ).toEqual(["1", "1.1", "2"]);
    expect(
      model.blocks.filter((b) => b.kind === "code").map((b) => (b as { caption: string }).caption),
    ).toEqual(["Listing 1. Prosjek", "Listing 2."]);
    expect(
      model.blocks.filter((b) => b.kind === "box").map((b) => (b as { label: string }).label),
    ).toEqual(["Thm 1.", "Proof"]);
    expect(model.blocks.find((b) => b.kind === "formula")).toMatchObject({ number: 1 });
  });
});

describe("the licence of an image (§2.7.2)", () => {
  const lines = (more: { source?: string; license?: string }) => {
    const node = {
      type: "image" as const,
      id: "00000000-0000-4000-8000-000000000001",
      widthPercent: 50,
      align: "center" as const,
      landscape: false,
      ...more,
    };
    const block = buildExportModel(
      { schemaVersion: 5, sources: [], nodes: [node as never] },
      LABELS,
      {
        kind: "legacy",
      },
    ).blocks[0]!;
    return block.kind === "image" ? block.source : null;
  };

  it("follows the source in the line under the image, or stands alone", () => {
    expect(lines({ source: "DZS", license: "CC BY 4.0" })).toBe(
      `${LABELS.source} DZS; ${LABELS.license} CC BY 4.0`,
    );
    expect(lines({ license: "CC0" })).toBe(`${LABELS.license} CC0`);
    expect(lines({})).toBeUndefined();
  });
});

describe("xmlEscape", () => {
  it("replaces characters XML 1.0 forbids and keeps valid ones", () => {
    expect(xmlEscape("a\u0000b\u000Bc\uD800d\tč\n")).toBe("a\uFFFDb\uFFFDc\uFFFDd\tč\n");
    expect(xmlEscape("\u{1F600}")).toBe("\u{1F600}");
  });
});

describe("title", () => {
  it("is the first level 1 heading even when it is empty", () => {
    const empty = { type: "heading" as const, id: id(30), level: 1 as const, children: [] };
    const later = {
      type: "heading" as const,
      id: id(31),
      level: 1 as const,
      children: [t("Second")],
    };
    expect(
      buildExportModel({ ...DOC, nodes: [empty, later] }, LABELS, { kind: "legacy" }).title,
    ).toBe("");
  });
});

describe("renderDocx", () => {
  const model = buildExportModel(DOC, LABELS, { kind: "legacy" });
  const bytes = renderDocx(model, COVER);
  const parts = entries(bytes);
  it("is byte-identical for the same input", () => {
    const hash = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
    expect(hash(renderDocx(model, COVER))).toBe(hash(bytes));
  });
  it("has the package parts and escapes text", () => {
    expect([...parts.keys()]).toEqual([
      "[Content_Types].xml",
      "_rels/.rels",
      "word/_rels/document.xml.rels",
      "word/styles.xml",
      "word/document.xml",
    ]);
    const doc = parts.get("word/document.xml") ?? "";
    expect(doc).toContain("Kompost &lt;1&gt; &amp; &quot;gradovi&quot;");
    expect(doc.indexOf("Seminarski rad")).toBeLessThan(doc.indexOf("Podnaslov"));
    expect(doc).toContain('<w:vertAlign w:val="superscript"/>');
    expect(doc).toContain('w:type="page"');
    expect(parts.get("word/_rels/document.xml.rels")).toContain(
      'Target="https://primjer.hr/?a=1&amp;b=2"',
    );
  });
  it("writes line feeds and tabs as breaks and tab stops", () => {
    const m = buildExportModel(
      { ...DOC, nodes: [{ type: "paragraph", id: id(20), children: [t("a\nb\tc")] }] },
      LABELS,
      { kind: "legacy" },
    );
    const doc = entries(renderDocx(m, COVER)).get("word/document.xml") ?? "";
    expect(doc).toContain(
      '<w:t xml:space="preserve">a</w:t><w:br/><w:t xml:space="preserve">b</w:t><w:tab/><w:t xml:space="preserve">c</w:t>',
    );
  });
  it("takes page shape from the setup, not the document", () => {
    const a5 = renderDocx(model, COVER, {
      widthTwips: 8391,
      heightTwips: 11906,
      marginTwips: 1134,
    });
    expect(entries(a5).get("word/document.xml")).toContain('w:w="8391"');
  });
});

describe("stored DOCX v5", () => {
  const input = (nodes: unknown[], sources: unknown[] = [], schemaVersion = 5) => ({
    body: JSON.stringify({ schemaVersion, nodes, sources }),
    labels: LABELS,
    revision: 7,
    savedAt: "2026-01-03T00:00:00Z",
    citations: { kind: "legacy" as const },
  });
  const render = (work: ReturnType<typeof input>) => {
    const result = renderWorkDocx(work);
    if (result.status !== "rendered") throw new Error(result.reason);
    return result;
  };
  const paragraph = {
    type: "paragraph",
    id: id(1),
    align: "justify",
    indent: 5,
    children: [t("Vrt", ["bold", "strike"])],
  };
  it("keeps the original snapshot, strike and layouts inside and outside a box", () => {
    const work = input([
      paragraph,
      {
        type: "box",
        kind: "definition",
        id: id(2),
        children: [{ ...paragraph, id: id(3), align: "right", indent: 2 }],
      },
    ]);
    const frozen = freezeWorkSnapshot(work);
    if (frozen.status !== "frozen") throw new Error(frozen.reason);
    expect(frozen.snapshot.document).toEqual(JSON.parse(work.body));
    const a = render(work);
    expect(a.snapshotSha256).toBe(frozen.snapshot.sha256);
    expect(a.bytes).toEqual(render(work).bytes);
    const files = entries(a.bytes);
    const xml = files.get("word/document.xml")!;
    expect(xml).toContain('<w:ind w:left="1800"/><w:jc w:val="both"/>');
    expect(xml).toContain('<w:ind w:left="720"/><w:jc w:val="right"/>');
    expect(xml.match(/<w:b\/><w:strike\/>/g)).toHaveLength(2);
    expect(files.has("word/numbering.xml")).toBe(false);
    const odt = renderWorkOdt(work);
    if (odt.status !== "rendered") throw new Error(odt.reason);
    expect(odt.snapshotSha256).toBe(frozen.snapshot.sha256);
    const content = entries(odt.bytes).get("content.xml")!;
    expect(content).toContain('fo:margin-left="1.2500in" fo:text-align="justify"');
    expect(content).toContain('fo:margin-left="0.5000in" fo:text-align="end"');
    expect(content).toContain('style:text-line-through-style="solid"');
  });
  const item = (n: number, level: number, type = "orderedItem") => ({
    type,
    id: id(n),
    level,
    children: [t("stavka")],
  });
  it("uses editable Word lists at all nine levels and restarts only the interrupted counters", () => {
    const files = entries(
      render(
        input([
          item(2, 0),
          item(7, 8),
          item(8, 0),
          item(3, 8, "bulletItem"),
          item(4, 0),
          paragraph,
          ...Array.from({ length: 9 }, (_, i) => item(10 + i, i)),
        ]),
      ).bytes,
    );
    const xml = files.get("word/document.xml")!;
    const numbering = files.get("word/numbering.xml")!;
    expect(files.get("[Content_Types].xml")).toContain('PartName="/word/numbering.xml"');
    expect(files.get("word/_rels/document.xml.rels")).toContain(
      '/numbering" Target="numbering.xml"',
    );
    expect([...xml.matchAll(/<w:numId w:val="(\d+)"\/>/g)].map((m) => Number(m[1]))).toEqual([
      1, 2, 1, 3, 1, 4, 5, 6, 7, 8, 9, 10, 11, 12,
    ]);
    expect(numbering.match(/<w:lvl w:ilvl=/g)).toHaveLength(18);
    expect(numbering).toContain(
      '<w:lvl w:ilvl="8"><w:start w:val="1"/><w:numFmt w:val="lowerRoman"/><w:lvlText w:val="%9."/>',
    );
    expect(numbering).toContain('<w:lvlText w:val="▪"/>');
    // The editor writes "1.", "a)" and "i.", and starts over at the fourth level.
    expect(
      Array.from(numbering.matchAll(/<w:lvlText w:val="(%[^"]+)"/gu), ([, text]) => text),
    ).toEqual(["%1.", "%2)", "%3.", "%4.", "%5)", "%6.", "%7.", "%8)", "%9."]);
    expect(numbering).toContain('<w:ind w:left="3447" w:hanging="283"/>');
    expect(xml).not.toContain("1. </w:t>");
  });
  it("writes the marker and the start of each list (v5 §2.16, §2.17)", () => {
    const work = input([
      { ...item(2, 0), listStyle: "decimalParen", start: 5 },
      { ...item(3, 0), listStyle: "decimalParen" },
      { ...item(4, 1), listStyle: "upperLetterDot" },
      { ...item(5, 1), listStyle: "upperRomanDot" },
      { ...item(6, 0), listStyle: "decimalParen", start: 1 },
      item(7, 0),
      { ...item(8, 0, "bulletItem"), listStyle: "dash" },
      item(10, 0, "bulletItem"),
      { ...item(11, 1), listStyle: "lowerLetterParen", start: 3 },
    ]);
    const files = entries(render(work).bytes);
    const numbering = files.get("word/numbering.xml")!;
    const ids = files.get("word/document.xml")!.matchAll(/<w:numId w:val="(\d+)"\/>/g);
    expect(Array.from(ids, (m) => Number(m[1]))).toEqual([1, 1, 2, 3, 4, 5, 6, 7, 8]);
    const instances = Array.from(numbering.matchAll(/<w:num .*?<\/w:num>/g), ([xml]) =>
      [
        ...xml.matchAll(/w:ilvl="(\d)"|w:(?:startOverride|start|numFmt|lvlText) w:val="([^"]+)"/g),
      ].map((m) => m[1] ?? m[2]),
    );
    expect(instances).toEqual([
      ["0", "5", "0", "5", "decimal", "%1)"],
      ["1", "1", "1", "1", "upperLetter", "%2."],
      ["1", "2", "1", "2", "upperRoman", "%2."],
      ["0", "1", "0", "1", "decimal", "%1)"],
      ["0", "2"],
      ["0", "0", "1", "bullet", "–"],
      [],
      ["1", "3"],
    ]);
    const odt = renderWorkOdt(work);
    if (odt.status !== "rendered") throw new Error(odt.reason);
    const text = entries(odt.bytes)
      .get("content.xml")!
      .replace(/<[^>]+>/g, " ");
    const markers = ["5)", "6)", "A.", "II.", "1)", "2.", "–", "•", "c)"];
    let at = -1;
    for (const marker of markers) {
      at = text.indexOf(marker, at + 1);
      expect(at, marker).toBeGreaterThan(-1);
    }
  });
  /** Per `w:num` the start it overrides, and which one each paragraph is in. */
  const numbered = (nodes: unknown[]) => {
    const files = entries(render(input(nodes)).bytes);
    const read = (name: string, pattern: RegExp) =>
      Array.from(files.get(name)!.matchAll(pattern), (m) => Number(m[1]));
    return {
      starts: read("word/numbering.xml", /<w:startOverride w:val="(\d+)"\/>/g),
      ids: read("word/document.xml", /<w:numId w:val="(\d+)"\/>/g),
    };
  };
  it("begins a new list at a start of the same style (v5 §2.17)", () => {
    expect(numbered([item(2, 0), item(3, 0), { ...item(4, 0), start: 5 }, item(5, 0)])).toEqual({
      starts: [1, 5],
      ids: [1, 1, 2, 2],
    });
  });
  it("counts from 1 after the last number, and letters from a after 30 times z (v5 §2.17)", () => {
    expect(numbered([{ ...item(2, 0), start: MAX_LIST_START }, item(3, 0), item(4, 0)])).toEqual({
      starts: [MAX_LIST_START, 1],
      ids: [1, 2, 2],
    });
    const letter = (n: number) => ({ ...item(n, 0), listStyle: "upperLetterDot" });
    const letters = [{ ...letter(2), start: 780 }, letter(3), letter(4), item(5, 0)];
    expect(numbered(letters)).toEqual({ starts: [780, 1, 783], ids: [1, 2, 2, 3] });
    const model = buildExportModel(
      { schemaVersion: 5, sources: [], nodes: letters } as unknown as CanonicalDocumentV5,
      LABELS,
      { kind: "legacy" },
    );
    expect(model.blocks.map((block) => "marker" in block && block.marker)).toEqual([
      `${"Z".repeat(30)}.`,
      "A.",
      "B.",
      "783.",
    ]);
  });
  it("keeps every marker short", () => {
    const longest = (style: (typeof ORDERED_LIST_STYLES)[number]) =>
      Math.max(
        ...Array.from({ length: MAX_LIST_START }, (_, i) => orderedMarker(0, i + 1, style).length),
      );
    expect(Object.fromEntries(ORDERED_LIST_STYLES.map((s) => [s, longest(s)]))).toEqual({
      decimalDot: 6,
      decimalParen: 6,
      lowerLetterParen: 31,
      upperLetterDot: 31,
      lowerRomanDot: 44,
      upperRomanDot: 44,
      lowerRomanParens: 45,
      decimalMultilevel: 5,
    });
  });
  it("keeps forward references, missing targets and citations in text and footnotes", () => {
    const citation = { type: "citation", sourceId: id(40), locator: "12", via: "A & B" };
    const work = input(
      [
        {
          ...paragraph,
          children: [
            { type: "crossReference", targetId: id(5) },
            { type: "crossReference", targetId: id(6) },
            { type: "crossReference", targetId: id(7) },
            citation,
            { type: "footnote", text: "Bilješka", content: [t("Bilješka "), citation] },
          ],
        },
        { type: "heading", id: id(5), level: 1, children: [t("Prvo")] },
        { type: "box", kind: "theorem", id: id(7), children: [{ ...paragraph, id: id(8) }] },
      ],
      [
        {
          type: "book",
          id: id(40),
          authors: [{ kind: "person", family: "Novak", given: "Iva" }],
          year: 2025,
          title: "A < B",
          place: "Grad",
          publisher: "Knjiga",
        },
      ],
    );
    const files = entries(render(work).bytes);
    const xml = files.get("word/document.xml")!;
    expect(xml).toContain(">1</w:t>");
    expect(xml).toContain(">[?]</w:t>");
    expect(xml).toContain(">Thm 1</w:t>");
    expect(xml).toContain("[A &amp; B → 1, 12]");
    expect(files.get("word/footnotes.xml")).toContain("[A &amp; B → 1, 12]");
    expect(xml.match(/Novak, Iva \(2025\). A &lt; B. Grad: Knjiga/g)).toHaveLength(1);
    expect(xml).not.toContain(id(40));
  });
  it.each([
    { mode: "intro", summary: "Sažetak", chapter: "2" },
    { mode: "body", summary: "1", chapter: "3" },
    { mode: "all", summary: "1", chapter: "3" },
  ] as const)(
    "uses the printed chapter label in references with $mode page numbering",
    ({ mode, summary, chapter }) => {
      const heading = (number: number, title: string) => ({
        type: "heading",
        id: id(number),
        level: 1,
        children: [t(title)],
      });
      const ref = (number: number) => ({ type: "crossReference", targetId: id(number) });
      const work = input([
        heading(2, "Sažetak"),
        heading(3, "Sadržaj"),
        heading(4, "Uvod"),
        {
          ...paragraph,
          children: [
            t("Sažetak: "),
            ref(2),
            t("; Poglavlje: "),
            ref(5),
            t("; Dodatak: "),
            ref(6),
            t("; Mjerenja: "),
            ref(8),
            { type: "footnote", text: "Ogledna bilješka" },
          ],
        },
        heading(5, "Rezultati pokusa"),
        heading(6, "9. Dodatak"),
        {
          type: "table",
          id: id(8),
          title: "Mjerenja",
          rows: [["A"]],
          header: false,
          stripes: false,
          landscape: false,
        },
      ]);
      const result = renderWorkDocx({
        ...work,
        labels: { ...LABELS, table: "Tablica" },
        pageSetup: {
          ...A4_PAGE,
          layout: { numberStart: mode, numberPosition: "right", romanFront: false },
        },
      });
      if (result.status !== "rendered") throw new Error(result.reason);
      const files = entries(result.bytes);
      const xml = files.get("word/document.xml")!;
      const visible = (fragment: string) =>
        Array.from(fragment.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/gu), (match) => match[1]).join(
          "",
        );
      const paragraphs = [...xml.matchAll(/<w:p(?: [^>]*)?>.*?<\/w:p>/gu)].map((match) => match[0]);
      const reference = paragraphs.find((line) => visible(line).startsWith("Sažetak: ")) ?? "";
      const resultHeading =
        paragraphs.find(
          (line) =>
            line.includes('<w:pStyle w:val="Heading1"/>') &&
            visible(line).endsWith("Rezultati pokusa"),
        ) ?? "";
      const caption = paragraphs.find((line) => visible(line) === "Tablica 1. Mjerenja") ?? "";
      expect(visible(reference)).toBe(
        `Sažetak: ${summary}; Poglavlje: ${chapter}; Dodatak: 9; Mjerenja: Tablica 1`,
      );
      expect(visible(resultHeading)).toBe(`${chapter} Rezultati pokusa`);
      const tocAnchor = resultHeading.match(
        /<w:bookmarkStart w:id="\d+" w:name="(Ductura\d+)"\/>/u,
      )?.[1];
      expect(tocAnchor).toBeDefined();
      const tocLine =
        paragraphs.find((line) => line.includes(`w:instr="PAGEREF ${tocAnchor} \\h"`)) ?? "";
      expect(visible(tocLine)).toBe(`${chapter} Rezultati pokusa`);
      const fields = [
        ...reference.matchAll(/<w:fldSimple w:instr="REF (_Ref\d+) \\h">(.*?)<\/w:fldSimple>/gu),
      ];
      const target = (source: string, value: string) => {
        const field = fields.find((entry) => visible(entry[2]!) === value);
        expect(field).toBeDefined();
        const mark = source.match(
          new RegExp(
            `<w:bookmarkStart w:id="(\\d+)" w:name="${field![1]}"/>(.*?)<w:bookmarkEnd w:id="\\1"/>`,
            "u",
          ),
        );
        expect(visible(mark?.[2] ?? "")).toBe(value);
        return mark?.[2] ?? "";
      };
      target(resultHeading, chapter);
      expect(target(caption, "Tablica 1")).toContain('w:instr="SEQ Tablica \\* ARABIC"');
      expect(fields.map((entry) => visible(entry[2]!))).toEqual([
        ...(mode === "intro" ? [] : ["1"]),
        chapter,
        "Tablica 1",
      ]);
      expect(files.get("word/footnotes.xml")).toContain("Ogledna bilješka");
    },
  );
  it.each([
    { title: "I što dalje", reference: "I što dalje" },
    { title: "C programski jezik", reference: "C programski jezik" },
    { title: "I. Dodatak", reference: "I" },
    { title: "V) Dopuna", reference: "V" },
    { title: "IV. Dodatak", reference: "IV" },
    { title: "IV Dodatak", reference: "IV" },
    { title: "9 Dodatak", reference: "9" },
  ])(
    "keeps the complete title only for ambiguous heading prefixes: $title",
    ({ title, reference }) => {
      const work = input([
        { ...paragraph, children: [t("Poglavlje: "), { type: "crossReference", targetId: id(2) }] },
        { type: "heading", id: id(2), level: 1, children: [t(title)] },
      ]);
      const result = renderWorkDocx({
        ...work,
        pageSetup: {
          ...A4_PAGE,
          layout: { numberStart: "body", numberPosition: "right", romanFront: false },
        },
      });
      if (result.status !== "rendered") throw new Error(result.reason);
      const xml = entries(result.bytes).get("word/document.xml")!;
      const flatten = (fragment: string) =>
        Array.from(fragment.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/gu), (match) => match[1]).join(
          "",
        );
      const lines = xml.split("</w:p>").map(flatten);
      expect(lines).toContain(title);
      expect(lines.find((line) => line.startsWith("Poglavlje: "))).toBe(`Poglavlje: ${reference}`);
    },
  );
  it("gives an ODT reference the number the ODT prints on the heading, also under a layout", () => {
    const heading = (n: number, title: string) => ({
      type: "heading",
      id: id(n),
      level: 1,
      children: [t(title)],
    });
    const result = renderWorkOdt({
      ...input([
        heading(2, "Sažetak"),
        heading(3, "Uvod"),
        { ...paragraph, children: [t("Vidi "), { type: "crossReference", targetId: id(3) }] },
      ]),
      pageSetup: {
        ...A4_PAGE,
        layout: { numberStart: "intro", numberPosition: "right", romanFront: false },
      },
    });
    if (result.status !== "rendered") throw new Error(result.reason);
    const lines = entries(result.bytes)
      .get("content.xml")!
      .split(/<\/text:[hp]>/u)
      .map((line) =>
        Array.from(line.matchAll(/(?:^|>)([^<>]+)(?=<|$)/gu), (match) => match[1]).join(""),
      );
    const number = lines.find((line) => line.endsWith("Uvod"))?.replace(/\s*Uvod$/u, "");
    expect(number).toMatch(/^\d/u);
    expect(lines).toContain(`Vidi ${number}`);
  });
  it("rejects invalid v5 values and v5-only fields in v4", () => {
    for (const work of [
      input([{ ...paragraph, indent: 6 }]),
      input([item(2, 9)]),
      input([paragraph], [], 4),
    ]) {
      expect(renderWorkDocx(work)).toEqual({ status: "unreadable", reason: "body_invalid" });
    }
  });
  it("embeds matching images once, preserves distinct drawings and refuses wrong bytes", async () => {
    const bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    const attachmentSha256 = createHash("sha256").update(bytes).digest("hex");
    const photo = {
      type: "image",
      attachmentId: id(50),
      attachmentSha256,
      align: "center",
      landscape: false,
      widthPercent: 50,
    };
    const work = input([
      { ...photo, id: id(1) },
      { ...photo, id: id(2) },
      { ...photo, id: id(3), attachmentSha256: "a".repeat(64) },
    ]);
    const result = await renderWorkDocxWithImages(work, async () => new Map([[id(50), { bytes }]]));
    if (result.status !== "rendered") throw new Error(result.reason);
    const files = entries(result.bytes);
    expect(files.has("word/media/image1.png")).toBe(true);
    expect(files.has("word/media/image2.png")).toBe(false);
    const xml = files.get("word/document.xml")!;
    expect(xml.match(/r:embed="rIdI1"/g)).toHaveLength(2);
    expect(xml).toContain('<wp:docPr id="2"');
    expect(xml).toContain(LABELS.imageUnavailable);
  });
});

describe("student print layout", () => {
  const facultyPageSetup = (profile: FacultyFormat | null) => pageSetupOf(profile, "preview");
  const rule = (name: string, value: FacultyRule["value"], label = name): FacultyRule => ({
    ruleId: "demo--" + name,
    label,
    value,
    category: "print",
    status: "verified",
  });
  const profile = (...rules: FacultyRule[]): FacultyFormat => ({
    profileId: "demo",
    packageVersion: "1",
    font: "Arial & Co, Serif",
    size: 11,
    spacing: 1.25,
    citationStyle: null,
    titlePageTemplateId: null,
    declarationId: null,
    tableLines: "grid" as const,
    tableWhole: null,
    rules,
  });
  const start = rule("page-number-start-at-intro", true);
  const section = rule("section-surgery-rules", {
    frontMatter: { numbering: "roman" },
    mainMatter: { numbering: "decimal", startAt: 1 },
  });
  const heading = (n: number, text: string, level: 1 | 2 | 3 = 1) => ({
    type: "heading" as const,
    level,
    id: id(n),
    children: [t(text)],
  });
  const br = (n: number) => ({ type: "pageBreak", id: id(n) }) as const;
  const print = (faculty: FacultyFormat | null, nodes: CanonicalDocumentV4["nodes"]) => {
    const model = buildExportModel({ schemaVersion: 4, sources: [], nodes }, LABELS, {
      kind: "legacy",
    });
    return entries(renderDocx(model, COVER, facultyPageSetup(faculty)));
  };

  it("uses only verified rules for this profile, with a conservative fallback", () => {
    const page = facultyPageSetup(
      profile(
        { ...start, status: "unverified" },
        { ...section, ruleId: "foreign--section-surgery-rules" },
        rule("margins", { left: 3, top: 2, right: -1, bottom: 3 }),
        rule("page-numbers", true),
      ),
    );
    expect(page.layout).toMatchObject({
      numberStart: "body",
      romanFront: false,
      numberPosition: "center",
    });
    expect(page.margins).toBeUndefined();
    expect(facultyPageSetup(null).layout).toMatchObject({
      numberStart: "body",
    });
    expect(facultyPageSetup(null).text).toMatchObject({ halfPoints: 24, line: 360 });
    expect(print(null, [heading(1, "Tekst")]).get("word/document.xml")).toContain(
      'w:fmt="decimal" w:start="1"',
    );
    expect(
      print(profile(rule("page-numbers", true, "Sve se stranice numeriraju")), [
        heading(1, "Tekst"),
      ]).get("word/document.xml"),
    ).toContain('w:fmt="decimal" w:start="2"');
  });

  it("binds a PAGE field to the real section and applies typography and asymmetric margins", () => {
    const doc = print(
      profile(
        rule("page-numbers", true, "Numeracija od Uvoda, dolje desno"),
        rule("margins", { left: 3, top: 2, right: 2.5, bottom: 3.5 }),
      ),
      [heading(1, "Sažetak"), br(2), heading(3, "1. Uvod"), br(4), heading(5, "Zaključak")],
    );
    const xml = doc.get("word/document.xml")!;
    expect(xml.match(/<w:sectPr>/gu)).toHaveLength(3);
    expect(xml.match(/<w:footerReference/gu)).toHaveLength(1);
    expect(xml).toContain('w:top="1134" w:right="1417" w:bottom="1984" w:left="1701"');
    expect(xml.match(/<w:pageBreakBefore\/>/gu)).toHaveLength(1);
    expect(xml).not.toContain('w:type="page"');
    const headings = xml
      .match(/<w:p>.*?<\/w:p>/gu)
      ?.filter((part) => part.includes('w:val="Heading1"'));
    expect(headings?.[1]).toContain(">1. Uvod</w:t>");
    expect(headings?.[1]?.match(/<w:t /gu)).toHaveLength(1);
    expect(headings?.[2]).toContain(">2 </w:t>");
    expect(doc.get("word/styles.xml")).toContain('w:ascii="Arial &amp; Co"');
    expect(doc.get("word/styles.xml")).toContain('w:sz w:val="22"');
    expect(doc.get("word/styles.xml")).toContain('w:line="300"');
    expect(doc.get("word/footer1.xml")).toContain('w:instr="PAGE"');
    expect(doc.get("word/footer1.xml")).toContain('w:jc w:val="right"');
    expect(doc.get("[Content_Types].xml")).toContain("/word/footer1.xml");
    expect(doc.get("word/_rels/document.xml.rels")).toContain('Id="rIdPage"');
  });

  it("waits for the first qualifying heading, even when Uvod occurs in prose", () => {
    const nodes = [
      heading(1, "Uvod u pravo"),
      heading(2, "Uvod", 3),
      { type: "paragraph" as const, id: id(3), children: [t("Uvod")] },
    ];
    expect(print(profile(start), nodes).has("word/footer1.xml")).toBe(false);
    const xml = print(profile(section), [
      ...nodes,
      heading(4, "II. Introduction", 2),
      heading(5, "Uvod"),
    ]).get("word/document.xml")!;
    expect(xml).toContain('w:fmt="upperRoman" w:start="1"');
    expect(xml.match(/w:fmt="decimal" w:start="1"/gu)).toHaveLength(1);
    expect(xml.indexOf("upperRoman")).toBeLessThan(xml.indexOf("II. Introduction"));
    const first = print(profile(section), [heading(1, "Uvod")]).get("word/document.xml")!;
    expect(first).not.toContain("upperRoman");
    expect(first.match(/Uvod/gu)).toHaveLength(1);
  });

  it("generates linked page references only for body headings below an empty contents title", () => {
    const xml = print(profile(section), [
      heading(1, "Sažetak"),
      br(2),
      heading(3, "SADRŽAJ"),
      br(4),
      heading(5, "Uvod"),
      heading(6, "Cilj & svrha", 2),
      br(7),
      heading(8, "2. Zaključak"),
    ]).get("word/document.xml")!;
    // Select the Word 2013+ branch, then the empty fallback used by the PDF converter.
    const choice =
      /<mc:AlternateContent [^>]+><mc:Choice Requires="w15">(.*?)<\/mc:Choice><mc:Fallback\/><\/mc:AlternateContent>/gu;
    const word = xml.replace(choice, "$1");
    const fallback = xml.replace(choice, "");
    expect(word.match(/w:fldCharType="\w+"/gu)).toEqual([
      'w:fldCharType="begin"',
      'w:fldCharType="separate"',
      'w:fldCharType="end"',
    ]);
    expect(word).toContain('<w:instrText xml:space="preserve"> TOC \\u \\h </w:instrText>');
    expect([...word.matchAll(/<w:outlineLvl w:val="(\d)"\/>/gu)].map((m) => m[1])).toEqual([
      "9",
      "9",
      "0",
      "1",
      "0",
    ]);
    const cached = word.split('w:fldCharType="separate"')[1]!.split('w:fldCharType="end"')[0]!;
    expect(cached.match(/PAGEREF /gu)).toHaveLength(3);
    expect(fallback).not.toMatch(/w:fldChar|w:instrText|w:outlineLvl/u);
    expect(fallback.match(/PAGEREF /gu)).toHaveLength(3);
    expect(xml.match(/PAGEREF /gu)).toHaveLength(3);
    for (const n of [1, 2, 3]) {
      expect(xml).toContain(`PAGEREF Ductura${n} \\h`);
      expect(xml).toContain(`w:anchor="Ductura${n}"`);
      expect(xml).toContain(`w:bookmarkStart w:id="${n}" w:name="Ductura${n}"`);
      expect(xml).toContain(`w:bookmarkEnd w:id="${n}"`);
    }
    expect(xml).toContain(">1 Uvod</w:t>");
    expect(xml).toContain(">1.1 Cilj &amp; svrha</w:t>");
    expect(xml.match(/2\. Zaključak/gu)).toHaveLength(2);
    expect(xml).not.toContain("2 2. Zaključak");
    expect(xml).not.toContain(">3 </w:t>");
  });

  it("closes a one-entry TOC in the same paragraph and omits it without listed headings", () => {
    const contents = heading(1, "Contents");
    const doc = (nodes: CanonicalDocumentV4["nodes"]) =>
      print(profile(start), nodes).get("word/document.xml")!;
    expect(doc([contents, heading(2, "Sažetak")])).not.toContain("w:fldChar");
    expect(doc([heading(2, "Uvod")])).not.toContain("w:fldChar");
    const xml = doc([contents, heading(2, "Uvod")]);
    const entry = xml.match(/<w:p>.*?<\/w:p>/gu)?.find((p) => p.includes("PAGEREF"));
    expect(entry).toMatch(
      /w:fldCharType="begin".*? TOC .*?w:fldCharType="separate".*?PAGEREF Ductura1.*?w:fldCharType="end"/u,
    );
  });

  it("leaves an author's own contents alone, even after a manual break", () => {
    const xml = print(profile(start), [
      heading(1, "Sadržaj"),
      br(2),
      { type: "paragraph", id: id(3), children: [t("Uvod .... 5")] },
      heading(4, "Uvod"),
    ]).get("word/document.xml")!;
    expect(xml).toContain("Uvod .... 5");
    expect(xml).not.toContain("PAGEREF");
    expect(xml).not.toContain("w:fldChar");
    expect(xml).not.toContain("w:bookmarkStart");
  });

  it("does not print an empty final sheet after a trailing separator", () => {
    const doc = (nodes: CanonicalDocumentV4["nodes"]) =>
      print(profile(start), nodes).get("word/document.xml");
    expect(doc([heading(1, "Uvod"), br(2)])).toBe(doc([heading(1, "Uvod")]));
  });

  it("continues after landscape content and does not add a page at the boundary", () => {
    const wide = {
      type: "table" as const,
      id: id(5),
      rows: [["A", "B"]],
      header: true,
      stripes: false,
    };
    const xml = print(profile(start), [
      heading(1, "Uvod"),
      br(2),
      { ...wide, landscape: true },
      br(3),
      heading(4, "Rezultati"),
    ]).get("word/document.xml")!;
    expect(xml).toContain('w:orient="landscape"');
    expect(xml.match(/<w:pgNumType/gu)).toHaveLength(3);
    expect(xml.match(/w:start="1"/gu)).toHaveLength(1);
    expect(xml).not.toContain("pageBreakBefore");
  });
});
