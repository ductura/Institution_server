// ED-POB-120-SRV: a list written by the Word export comes back through the preview with lists, the
// save and the next export with its markers, first numbers and levels; and the contract of that
// preview publishes exactly the values of document v5. Invented text only.
import { readFileSync } from "node:fs";

import { Value } from "@sinclair/typebox/value";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../locales/index.ts";
import { IMPORT_READ_LIMITS, ROUTES } from "../../server/contracts/index.ts";
import {
  BULLET_LIST_STYLES,
  canonicalizeJcs,
  MAX_LIST_START,
  ORDERED_LIST_STYLES,
  validateDocumentV5,
  verifyVersionedDocumentSnapshot,
  type CanonicalDocumentV5,
  type DocumentNodeV5,
} from "../../server/domain/index.ts";
import { A4_PAGE, renderWorkDocx } from "../../server/downloads/export/index.ts";
import { prepareDocxImportV4 } from "../../server/import/docx/index.ts";

/** Markers `preview-lists` does not name (document v5, §11.4): it gives the usual one instead. */
const NOT_READ = { lowerRomanParens: "lowerRomanDot", decimalMultilevel: "decimalDot" } as const;
const READ = ORDERED_LIST_STYLES.filter((style) => !(style in NOT_READ));

describe("a list exported to Word and imported again", () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
  type List = Record<string, unknown>;
  const document = (items: readonly List[]) => {
    const checked = validateDocumentV5({
      schemaVersion: 5,
      nodes: items.map((own, i) => ({
        id: uuid(i + 1),
        children: [{ type: "text", text: `Izmišljena stavka ${i + 1}`, marks: ["imported"] }],
        ...own,
      })),
      sources: [],
    });
    if (!checked.ok) throw new Error(JSON.stringify(checked.errors));
    return checked.doc;
  };
  const inputOf = (doc: CanonicalDocumentV5) => ({
    body: JSON.stringify(doc),
    revision: 1,
    savedAt: "2026-12-27T10:00:00.000Z",
    labels: merlinHr.exportLabels,
    pageSetup: A4_PAGE,
    citations: { kind: "styled", style: "apa" } as const,
  });
  const exported = (doc: CanonicalDocumentV5) => {
    const file = renderWorkDocx(inputOf(doc));
    if (file.status !== "rendered") throw new Error(file.status);
    const zip = unzipSync(file.bytes);
    return {
      bytes: file.bytes,
      numbering: strFromU8(zip["word/numbering.xml"]!),
      references: strFromU8(zip["word/document.xml"]!).match(/<w:numPr>.*?<\/w:numPr>/gu),
    };
  };
  const o = (level: number, own: List = {}): List => ({
    type: "orderedItem",
    ...(level === 0 ? {} : { level }),
    ...own,
  });
  const b = (level: number, own: List = {}): List => ({ ...o(level, own), type: "bulletItem" });

  it.each<[string, List[]]>([
    ["every numbered marker", ORDERED_LIST_STYLES.map((listStyle) => o(1, { listStyle }))],
    ["every bullet", BULLET_LIST_STYLES.map((listStyle) => b(2, { listStyle }))],
    ["the levels of 1.1", [0, 1, 2, 1, 0].map((l) => o(l, { listStyle: "decimalMultilevel" }))],
    [
      "(i) under a number",
      [o(0), o(1, { listStyle: "lowerRomanParens" }), o(1, { listStyle: "lowerRomanParens" })],
    ],
    ["a start number", [o(0, { start: 5 }), o(0), o(1, { start: 3 }), o(1), o(0)]],
    ["nested levels", [o(0), o(1), b(2), o(1), ...[2, 3, 4, 5, 6, 7, 8].map((l) => o(l)), o(0)]],
    [
      "two separate lists",
      [
        o(0, { listStyle: "decimalParen" }),
        o(0, { listStyle: "decimalParen" }),
        o(0, { start: 1 }),
        o(0),
        { type: "paragraph" },
        o(0),
        o(0, { start: 1, listStyle: "upperRomanDot" }),
      ],
    ],
  ])("keeps %s through the import, the save and the next export", async (_name, items) => {
    const work = document(items.map((own) => ({ ...own })));
    const first = exported(work);
    const prepared = prepareDocxImportV4({
      bytes: first.bytes,
      documentId: "izmisljeni-rad",
      fileName: "Rad.docx",
      limits: IMPORT_READ_LIMITS,
      withLists: true,
      full: true,
    });
    if (!prepared.ok) throw new Error(prepared.code);
    expect(prepared.preview.manifest.contentSchemaVersion).toBe(5);

    // The save keeps the canonical text: read back, the snapshot is the same document v5.
    const saved = await verifyVersionedDocumentSnapshot(
      Buffer.from(prepared.preview.contentCanonical, "utf8"),
    );
    if (!saved.ok || saved.document.schemaVersion !== 5) throw new Error("the snapshot is not v5");
    expect(canonicalizeJcs(saved.document)).toBe(prepared.preview.contentCanonical);
    const body = saved.document.nodes.slice(-items.length);
    const usual = (nodes: readonly DocumentNodeV5[]) => {
      // A marker written out that the level shows anyway is the same marker.
      const levels = {
        bulletItem: ["disc", "circle", "square"],
        orderedItem: ["decimalDot", "lowerLetterParen", "lowerRomanDot"],
      };
      return nodes.map(({ id: _id, ...node }) => {
        if (node.type !== "bulletItem" && node.type !== "orderedItem") return node;
        return { ...node, listStyle: node.listStyle ?? levels[node.type][(node.level ?? 0) % 3] };
      });
    };
    expect(usual(body)).toEqual(usual(work.nodes));

    const again = exported({ ...saved.document, nodes: body });
    expect(again.numbering).toBe(first.numbering);
    expect(again.references).toEqual(first.references);
  });
});

describe("a marker the answers published before it do not name", () => {
  it.each(Object.entries(NOT_READ))(
    "is %s in the file and %s in those answers, with the same text",
    (own, published) => {
      const id = "00000000-0000-4000-8000-000000000001";
      const children = [{ type: "text", text: "Izmišljena stavka", marks: ["imported"] }];
      const item = { type: "orderedItem", id, level: 1, listStyle: own, children };
      const file = renderWorkDocx({
        body: JSON.stringify({ schemaVersion: 5, nodes: [item], sources: [] }),
        revision: 1,
        savedAt: "2026-12-27T10:00:00.000Z",
        labels: merlinHr.exportLabels,
        pageSetup: A4_PAGE,
        citations: { kind: "styled", style: "apa" },
      });
      if (file.status !== "rendered") throw new Error(file.status);
      const prepared = prepareDocxImportV4({
        bytes: file.bytes,
        documentId: "izmisljeni-rad",
        fileName: "Rad.docx",
        limits: IMPORT_READ_LIMITS,
        withLists: true,
      });
      if (!prepared.ok) throw new Error(prepared.code);
      const imported = JSON.parse(prepared.preview.contentCanonical) as { nodes: object[] };
      expect(imported.nodes.at(-1)).toMatchObject({
        type: "orderedItem",
        level: 1,
        listStyle: published,
        children,
      });
    },
  );
});

describe("the contract of the preview with lists", () => {
  const ID = "work.imports.preview-lists.post";
  const schema = ROUTES.find((route) => route.id === ID)!.responses[0]!.body!;
  const file = new URL(`../../server/contracts/vectors/${ID}.json`, import.meta.url);
  const { vectors } = JSON.parse(readFileSync(file, "utf8")) as {
    vectors: { kind: string; response: { body: { content: { nodes: { id: string }[] } } } }[];
  };
  const { body } = vectors.find((vector) => vector.kind === "success")!.response;
  const accepts = (type: string, own: Record<string, unknown>) => {
    const node = { type, id: body.content.nodes[0]!.id, children: [], ...own };
    return Value.Check(schema, { ...body, content: { ...body.content, nodes: [node] } });
  };

  it("accepts exactly the markers of document v5 the import reads", () => {
    const all = [...BULLET_LIST_STYLES, ...ORDERED_LIST_STYLES, "decimal"];
    const taken = (type: string) => all.filter((listStyle) => accepts(type, { listStyle }));
    expect(taken("bulletItem")).toEqual([...BULLET_LIST_STYLES]);
    expect(taken("orderedItem")).toEqual(READ);
  });

  it("accepts the levels and first numbers of document v5 and no others", () => {
    const starts = [0, 1, MAX_LIST_START, MAX_LIST_START + 1];
    expect(starts.map((start) => accepts("orderedItem", { start }))).toEqual([
      false,
      true,
      true,
      false,
    ]);
    const levels = [-1, 0, 8, 9];
    expect(levels.map((level) => accepts("bulletItem", { level }))).toEqual([
      false,
      true,
      true,
      false,
    ]);
    expect(accepts("bulletItem", { start: 1 })).toBe(false);
  });
});
