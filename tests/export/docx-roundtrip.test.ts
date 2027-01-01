// Export then import (ED-POB-75-SRV): a made-up work written by the Word export is read back by the
// Word import. What does not come back as it was written stands in LOSSES, a closed list, and each
// case holds the exact blocks that come back. So a new loss fails the test, and so does a loss that
// is gone: whoever repairs one takes it off the list here.
//
// The list records what the code does now. It is not a list of what is right.
import { createHash } from "node:crypto";
import { crc32, deflateSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { merlinHr } from "../../locales/index.ts";
import { IMPORT_READ_LIMITS } from "../../server/contracts/index.ts";
import { validateVersionedDocument } from "../../server/domain/index.ts";
import { renderWorkDocxWithImages, type ExportLabels } from "../../server/downloads/index.ts";
import { readDocxV4 } from "../../server/import/docx/index.ts";

type Json = Record<string, unknown>;
type Version = 4 | 5;

const LABELS: ExportLabels = {
  listing: "Ispis",
  codeRoles: { output: "Izlaz", before: "Prije", after: "Poslije" },
  codeLines: "redci",
  table: "Tablica",
  image: "Slika",
  source: "Izvor:",
  imageUnavailable: "Slika nije dostupna.",
  license: "Licencija:",
  music: { abc: "Notni zapis (ABC)", musicxml: "Notni zapis (MusicXML)" },
  citations: merlinHr.exportLabels.citations,
  literature: merlinHr.exportLabels.literature,
  boxes: {
    definition: "Definicija",
    theorem: "Teorem",
    lemma: "Lema",
    corollary: "Korolar",
    example: "Primjer",
    remark: "Napomena",
    proof: "Dokaz",
  },
};

const uuid = (n: number): string => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const t = (text: string, ...marks: unknown[]): Json => ({ type: "text", text, marks });
const p = (...children: Json[]): Json => ({ type: "paragraph", children });
const line = (text: string, ...marks: unknown[]): Json => p(t(text, ...marks));

/** A whole grey PNG: the export checks its size and its SHA-256. */
function png(width: number, height: number): Uint8Array {
  const chunk = (type: string, data: Uint8Array): Buffer => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  return new Uint8Array(
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk("IHDR", header),
      chunk("IDAT", deflateSync(Buffer.alloc((width + 1) * height))),
      chunk("IEND", new Uint8Array(0)),
    ]),
  );
}
const PICTURE = png(40, 20);
const PICTURE_SHA = createHash("sha256").update(PICTURE).digest("hex");
const ATTACHMENT = uuid(0xa1);
const SOURCE = uuid(0xb1);
const TARGET = uuid(0xc1);

/** Everything the way through Word is known to lose or change. */
const LOSSES = {
  coverAdded: "the title page and its page break come back as paragraphs of the text",
  headingNumber: "the number of a heading becomes part of its text",
  supSub: "superscript and subscript are gone, not counted as left out",
  highlight: "the highlight is gone, not counted as left out",
  language: "the language of the text is gone, not counted as left out",
  strike: "the strikethrough is gone, not counted as left out",
  linkTarget: "the address of a link is gone, only the underline stays, not counted as left out",
  alignment: "alignment and indent of a paragraph are gone, not counted as left out",
  listAsText: "a v4 list comes back as paragraphs with the marker in the text",
  listLevel: "the level of a list item is gone, not counted as left out",
  orderedAsBullet: "a numbered item comes back as a bullet, not counted as left out",
  quoteAsText: "a v4 quote comes back as a paragraph",
  codeAsText: "a code block comes back as a paragraph per line, without the language",
  boxAsText: "a box comes back as its label and its paragraphs",
  captionAsText: "a caption, with its number, and a source line come back as paragraphs",
  formulaInLine: "a numbered formula comes back inside a paragraph, its tabs and number as text",
  formulaBraces: "the TeX of a formula gets braces that were not written",
  formulaTag: "align* comes back as aligned, the tag of a row as text in that row",
  footnoteFormat: "a footnote keeps only its plain text",
  citation: "v4 writes no citation, so it is gone; v5 writes it as text, with the list of sources",
  crossReference: "v4 writes no cross-reference, so it is gone; v5 writes it as text",
  tableLook: "stripes, fills and column widths of a table are gone, not counted as left out",
  tableSpacing: "a table without a source line is followed by an empty paragraph",
  landscape: "the landscape page is gone and an empty paragraph stays before and after it",
  imageLayout: "crop, alignment, wrapping and alternative text of an image are gone, width changes",
  pageBreak: "a page break comes back as a paragraph with one space",
} as const;
type Loss = keyof typeof LOSSES;

/** What comes back: `out` stands only where it is not what was written. */
type Back = {
  readonly lost: readonly Loss[];
  readonly out?: readonly Json[];
  readonly fields?: number;
};
type Case = {
  readonly name: string;
  readonly nodes: readonly Json[];
  /** A missing version is one whose documents cannot hold these nodes. */
  readonly back: { readonly [V in Version]?: Back };
};

const block = (type: string, ...children: Json[]): Json => ({ type, children });
const both = (back: Back) => ({ 4: back, 5: back });
/** v5 numbers its captions with a Word field, which the import counts as one left-out field. */
const captioned = (back: Back) => ({ 4: back, 5: { ...back, fields: 1 } });
const table = (rows: string[][], more: Json = {}): Json => ({
  type: "table",
  rows,
  header: false,
  stripes: false,
  landscape: false,
  ...more,
});
const image = (more: Json): Json => ({
  type: "image",
  attachmentId: ATTACHMENT,
  attachmentSha256: PICTURE_SHA,
  widthPercent: 50,
  align: "center",
  landscape: false,
  ...more,
});
const SQUARED = { type: "inlineFormula", tex: "x^{2}" };
const SQUARED_BACK = { type: "inlineFormula", tex: "{x}^{2}" };
const EMPTY = block("paragraph");
const REFERENCE = "[1] Izmišljeni, Ivo (2020). Izmišljena knjiga. Zagreb: Izmišljena naklada";

const CASES: readonly Case[] = [
  {
    name: "characters that break formats",
    nodes: [line("{ } \\ ~ < > & \" ' ćčžšđ")],
    back: both({ lost: [] }),
  },
  {
    name: "bold, italic and underline",
    nodes: [
      p(
        t("obično "),
        t("masno ", "bold"),
        t("koso ", "italic"),
        t("oboje", "bold", "italic"),
        t(" crta", "underline"),
      ),
    ],
    back: both({ lost: [] }),
  },
  {
    name: "plain footnote",
    nodes: [p(t("Tekst"), { type: "footnote", text: "Bilješka" })],
    back: both({ lost: [] }),
  },
  {
    name: "headings",
    nodes: [1, 2, 3].map((level) => ({ type: "heading", level, children: [t(`Razina ${level}`)] })),
    // A v5 export marks the number it adds, so only an older one types it into the title.
    back: {
      4: {
        lost: ["headingNumber"],
        out: ["1", "1.1", "1.1.1"].map((number, i) => ({
          type: "heading",
          level: i + 1,
          children: [t(`${number} Razina ${i + 1}`)],
        })),
      },
      5: { lost: [] },
    },
  },
  {
    name: "superscript and subscript",
    nodes: [p(t("x"), t("2", "sup"), t("i", "sub"))],
    back: both({ lost: ["supSub"], out: [line("x2i")] }),
  },
  {
    name: "highlight",
    nodes: [line("istaknuto", { type: "highlight", color: "#ffff00" })],
    back: both({ lost: ["highlight"], out: [line("istaknuto")] }),
  },
  {
    name: "language",
    nodes: [line("english", { type: "lang", lang: "en" })],
    back: both({ lost: ["language"], out: [line("english")] }),
  },
  {
    name: "link",
    nodes: [line("poveznica", { type: "link", href: "https://example.org/a" })],
    back: both({ lost: ["linkTarget"], out: [line("poveznica", "underline")] }),
  },
  {
    name: "strikethrough",
    nodes: [line("precrtano", "strike")],
    back: { 5: { lost: ["strike"], out: [line("precrtano")] } },
  },
  {
    name: "alignment and indent",
    nodes: [{ ...line("desno"), align: "right", indent: 2 }],
    back: { 5: { lost: ["alignment"], out: [line("desno")] } },
  },
  {
    name: "bullet",
    nodes: [block("bulletItem", t("točka"))],
    back: { 4: { lost: ["listAsText"], out: [line("• točka")] }, 5: { lost: [] } },
  },
  {
    name: "nested bullets",
    nodes: [1, 2].map((level) => ({ ...block("bulletItem", t(`dublje ${level}`)), level })),
    back: {
      4: { lost: ["listAsText"], out: [line("◦ dublje 1"), line("▪ dublje 2")] },
      5: {
        lost: ["listLevel"],
        out: [block("bulletItem", t("dublje 1")), block("bulletItem", t("dublje 2"))],
      },
    },
  },
  {
    name: "numbered list",
    nodes: [
      block("orderedItem", t("prva")),
      { ...block("orderedItem", t("unutar")), level: 1 },
      block("orderedItem", t("druga")),
    ],
    back: {
      4: { lost: ["listAsText"], out: [line("1. prva"), line("a) unutar"), line("2. druga")] },
      5: {
        lost: ["orderedAsBullet", "listLevel"],
        out: ["prva", "unutar", "druga"].map((text) => block("bulletItem", t(text))),
      },
    },
  },
  {
    name: "quote",
    nodes: [block("quote", t("Citat"))],
    back: { 4: { lost: ["quoteAsText"], out: [line("Citat")] }, 5: { lost: [] } },
  },
  {
    name: "code block",
    nodes: [{ ...block("codeBlock", t("a = 1\n  b = 2")), language: "python", caption: "Zbroj" }],
    back: captioned({
      lost: ["codeAsText", "captionAsText"],
      out: [line("a = 1"), line("  b = 2"), line("Ispis 1. Zbroj")],
    }),
  },
  {
    name: "box",
    nodes: [{ ...block("box", line("Prvi"), line("Drugi")), kind: "definition" }],
    back: captioned({
      lost: ["boxAsText"],
      out: [line("Definicija 1.", "bold"), line("Prvi"), line("Drugi")],
    }),
  },
  {
    name: "formula in the text",
    nodes: [p(t("Vrijedi "), SQUARED, t("."))],
    back: both({ lost: ["formulaBraces"], out: [p(t("Vrijedi "), SQUARED_BACK, t("."))] }),
  },
  {
    name: "numbered formula",
    nodes: [{ type: "formula", tex: "x^{2}" }],
    back: captioned({
      lost: ["formulaInLine", "formulaBraces"],
      out: [p(t(" "), SQUARED_BACK, t(" (1)"))],
    }),
  },
  {
    name: "aligned formula with tags",
    nodes: [{ type: "formula", tex: "\\begin{align*}a&=b\\tag{1}\\\\c&=d\\tag{2}\\end{align*}" }],
    back: captioned({
      lost: ["formulaInLine", "formulaTag"],
      out: [
        p(
          t(" "),
          {
            type: "inlineFormula",
            tex: "\\begin{aligned} a&=b &&\\text{(1)} \\\\ c&=d &&\\text{(2)} \\end{aligned}",
          },
          t(" (1)"),
        ),
      ],
    }),
  },
  {
    name: "footnote with formatting",
    nodes: [
      p(t("Tekst"), {
        type: "footnote",
        text: "Vidi knjigu",
        content: [t("Vidi "), t("knjigu", "italic")],
      }),
    ],
    back: both({
      lost: ["footnoteFormat"],
      out: [p(t("Tekst"), { type: "footnote", text: "Vidi knjigu" })],
    }),
  },
  {
    name: "cross-reference",
    nodes: [
      { ...block("heading", t("Cilj")), id: TARGET, level: 1 },
      p(t("Vidi "), { type: "crossReference", targetId: TARGET }),
    ],
    back: {
      4: {
        lost: ["headingNumber", "crossReference"],
        out: [{ ...block("heading", t("1 Cilj")), level: 1 }, line("Vidi ")],
      },
      5: {
        lost: ["crossReference"],
        out: [{ ...block("heading", t("Cilj")), level: 1 }, line("Vidi 1")],
        fields: 1,
      },
    },
  },
  {
    name: "table with header, joined cells, look, title and source",
    nodes: [
      table(
        [
          ["Grad", "Udio"],
          ["Izmišljeni", "12 %"],
          ["Zajedno", ""],
        ],
        {
          header: true,
          stripes: true,
          headerFill: "#dddddd",
          cellFills: [{ color: "#ff0000", column: 0, row: 1 }],
          merges: [{ column: 0, columnSpan: 2, row: 2, rowSpan: 1 }],
          title: "Kompost",
          source: "Mjerenje",
        },
      ),
    ],
    back: captioned({
      lost: ["captionAsText", "tableLook"],
      out: [
        line("Tablica 1. Kompost"),
        table(
          [
            ["Grad", "Udio"],
            ["Izmišljeni", "12 %"],
            ["Zajedno", ""],
          ],
          { header: true, merges: [{ column: 0, columnSpan: 2, row: 2, rowSpan: 1 }] },
        ),
        line("Izvor: Mjerenje"),
      ],
    }),
  },
  {
    name: "table with column widths",
    nodes: [table([["A", "1"]], { columnWidths: [60, 140] })],
    back: {
      5: {
        lost: ["captionAsText", "tableLook", "tableSpacing"],
        out: [line("Tablica 1."), table([["A", "1"]]), EMPTY],
        fields: 1,
      },
    },
  },
  {
    name: "table on a landscape page",
    nodes: [table([["A", "1"]], { landscape: true }), line("dalje")],
    back: captioned({
      lost: ["captionAsText", "landscape", "tableSpacing"],
      out: [EMPTY, line("Tablica 1."), table([["A", "1"]]), EMPTY, EMPTY, line("dalje")],
    }),
  },
  {
    name: "image with title, source and crop",
    nodes: [
      image({
        align: "left",
        title: "Graf",
        source: "Autor",
        crop: { bottom: 0, left: 10, right: 0, top: 0 },
      }),
    ],
    back: captioned({
      lost: ["captionAsText", "imageLayout"],
      out: [image({ widthPercent: 52 }), line("Slika 1. Graf"), line("Izvor: Autor")],
    }),
  },
  {
    name: "image with alternative text beside the text",
    nodes: [image({ align: "right", alt: "Opis", wrap: true })],
    back: {
      5: {
        lost: ["captionAsText", "imageLayout"],
        out: [image({ widthPercent: 52 }), line("Slika 1.")],
        fields: 1,
      },
    },
  },
  {
    name: "page break",
    nodes: [line("prije"), { type: "pageBreak" }, line("poslije")],
    back: both({ lost: ["pageBreak"], out: [line("prije"), line(" "), line("poslije")] }),
  },
  {
    name: "citation",
    nodes: [p(t("Tvrdnja "), { type: "citation", sourceId: SOURCE, locator: "12" })],
    back: {
      4: { lost: ["citation"], out: [line("Tvrdnja ")] },
      5: { lost: ["citation"], out: [line("Tvrdnja [1, 12]"), line(REFERENCE)] },
    },
  },
];

/**
 * The title page that the export writes before the text: eleven lines, of which only the fifth, the
 * title of the work (its first chapter), has text here, and the page break.
 */
function coverBack(nodes: readonly Json[]): Json[] {
  const chapter = nodes.find((node) => node["type"] === "heading" && node["level"] === 1);
  const title = chapter ? block("paragraph", ...(chapter["children"] as Json[])) : EMPTY;
  return [...Array.from({ length: 11 }, (_, i) => (i === 4 ? title : EMPTY)), line(" ")];
}
const START = "Početak provjere";

/** The blocks without their ids, which the import makes anew, and without the `imported` mark. */
function comparable(nodes: unknown): Json[] {
  return JSON.parse(
    JSON.stringify(nodes, (key, value: unknown) => {
      if (key === "id") return undefined;
      return key === "marks" ? (value as unknown[]).filter((m) => m !== "imported") : value;
    }),
  ) as Json[];
}

/** Marks of every text of the document, at any depth. */
function marksOf(value: unknown): unknown[][] {
  if (typeof value !== "object" || value === null) return [];
  const node = value as Json;
  const own = node["type"] === "text" ? [node["marks"] as unknown[]] : [];
  return [...own, ...Object.values(node).flatMap(marksOf)];
}

async function roundTrip(
  version: Version,
  nodes: readonly Json[],
  citations: Parameters<typeof renderWorkDocxWithImages>[0]["citations"] = { kind: "legacy" },
) {
  let next = 0x1000;
  const withIds = (node: Json): Json => ({
    id: uuid((next += 1)),
    ...node,
    ...(node["type"] === "box" ? { children: (node["children"] as Json[]).map(withIds) } : {}),
  });
  const doc = {
    schemaVersion: version,
    nodes: [line(START), ...nodes].map(withIds),
    sources: [
      {
        id: SOURCE,
        type: "book",
        authors: [{ kind: "person", family: "Izmišljeni", given: "Ivo" }],
        year: 2020,
        title: "Izmišljena knjiga",
        place: "Zagreb",
        publisher: "Izmišljena naklada",
      },
    ],
  };
  const checked = validateVersionedDocument(doc);
  if (!checked.ok) throw new Error(`not a valid work: ${JSON.stringify(checked.errors)}`);
  const rendered = await renderWorkDocxWithImages(
    {
      body: JSON.stringify(doc),
      revision: 1,
      savedAt: "2026-12-22T10:00:00.000Z",
      labels: LABELS,
      citations,
    },
    () => Promise.resolve(new Map([[ATTACHMENT, { bytes: PICTURE }]])),
  );
  if (rendered.status !== "rendered") throw new Error(`not rendered: ${rendered.reason}`);
  let made = 0;
  const read = readDocxV4(
    rendered.bytes,
    IMPORT_READ_LIMITS,
    () => uuid((made += 1)),
    new Map([[PICTURE_SHA, { attachmentId: ATTACHMENT, attachmentSha256: PICTURE_SHA }]]),
  );
  if (!read.ok) throw new Error(`refused: ${read.code}`);
  const all = comparable(read.content.nodes);
  const cover = coverBack(nodes);
  // The title page stands before every text, so it is checked every time.
  expect(all.slice(0, cover.length + 1)).toEqual([...cover, line(START)]);
  return {
    nodes: all.slice(cover.length + 1),
    omitted: read.omitted,
    marks: marksOf(read.content.nodes),
  };
}

const leftOut = (fields = 0) => (fields === 0 ? [] : [{ omittedKind: "field", count: fields }]);

describe.each([4, 5] as const)("renderDocx then readDocxV4, a v%i work", (version) => {
  const cases = CASES.flatMap(({ name, nodes, back }) => {
    const of = back[version];
    return of ? [{ name, nodes, ...of }] : [];
  });

  it.each(cases)("$name: $lost", async ({ nodes, lost, out, fields }) => {
    const read = await roundTrip(version, nodes);
    expect(read.nodes).toEqual(out ?? nodes);
    expect(read.omitted).toEqual(leftOut(fields));
    // Text from Word is never counted as typed by the student.
    expect(read.marks.every((marks) => marks.includes("imported"))).toBe(true);
    // A case with a loss shows it, and a case without one has nothing to show.
    if (lost.length > 0) expect(out).not.toEqual(nodes);
    else expect(out).toBeUndefined();
  });

  it("loses nothing more when all the cases stand in one work", async () => {
    const read = await roundTrip(
      version,
      cases.flatMap(({ nodes }) => nodes),
    );
    const types = (nodes: readonly Json[]) => nodes.map((node) => node["type"]);
    expect(types(read.nodes)).toEqual(types(cases.flatMap(({ nodes, out }) => out ?? nodes)));
    const fields = cases.reduce((sum, c) => sum + (c.fields ?? 0), 0);
    expect(read.omitted).toEqual(leftOut(fields));
  });
});

// ED-POB-177-SRV: the indirect citation and a direct one of the same book stay distinct.
it("reads back the v5 indirect citation with its via text and locator from Word", async () => {
  const cite = { type: "citation", sourceId: SOURCE };
  const paragraph = p(
    t("Vidi "),
    { ...cite, locator: "9", via: "Čović & Žić, 1973" },
    t(" i "),
    { ...cite, locator: "10" },
    t("."),
  );
  const read = await roundTrip(5, [paragraph], { kind: "styled", style: "fpzg" });
  expect(read.nodes[0]).toEqual(
    line("Vidi (Čović & Žić, 1973, cit. prema Izmišljeni, 2020: 9) i (Izmišljeni, 2020: 10)."),
  );
});

it("has a case for every loss on the list", () => {
  const shown = CASES.flatMap(({ back }) => Object.values(back).flatMap(({ lost }) => lost));
  // The title page is not a block of the work: roundTrip checks it before every case.
  expect([...new Set<string>([...shown, "coverAdded"])].sort()).toEqual(Object.keys(LOSSES).sort());
});
