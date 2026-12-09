import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import { newNodeId, type CanonicalDocumentV4, type NodeId } from "../../domain/index.ts";
import { xmlEscape } from "./docx.ts";
import { buildExportModel, renderDocx, type ExportCover, type ExportLabels } from "./index.ts";
import { orderedMarker } from "./model.ts";

const LABELS: ExportLabels = {
  listing: "Listing",
  table: "Table",
  image: "Figure",
  source: "Source:",
  imageUnavailable: "Image unavailable.",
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
    const kinds = buildExportModel(items, LABELS).blocks.map((block) =>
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

  it("numbers each level as Word's multilevel list and restarts the deeper levels", () => {
    const markers = buildExportModel(levels, LABELS).blocks.map((block) =>
      block.kind === "ordered" || block.kind === "bullet" ? `${block.level}:${block.marker}` : "",
    );
    expect(markers).toEqual([
      "0:1.",
      "1:a.",
      "1:b.",
      "2:i.",
      "0:2.",
      "1:a.",
      "0:•",
      "1:◦",
      "2:▪",
      // A bullet broke the numbered run: the next item starts again.
      "1:a.",
    ]);
  });

  it("counts letters and roman numerals past the first few", () => {
    expect([1, 26, 27, 28].map((n) => orderedMarker(1, n))).toEqual(["a.", "z.", "aa.", "bb."]);
    expect([1, 4, 9, 14, 40].map((n) => orderedMarker(2, n))).toEqual([
      "i.",
      "iv.",
      "ix.",
      "xiv.",
      "xl.",
    ]);
  });

  it("indents each level one step further in the DOCX", () => {
    const xml = entries(renderDocx(buildExportModel(levels, LABELS), COVER)).get(
      "word/document.xml",
    )!;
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
  const model = buildExportModel(DOC, LABELS);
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
    expect(buildExportModel({ ...DOC, nodes: [empty, later] }, LABELS).title).toBe("");
  });
});

describe("renderDocx", () => {
  const model = buildExportModel(DOC, LABELS);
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
