import { describe, expect, it } from "vitest";

import { createTextAnchor } from "../index.ts";
import {
  newNodeId,
  isSourceId,
  validateVersionedDocument,
  verifyVersionedDocumentSnapshot,
  type CanonicalDocumentV4,
  type InlineNodeV4,
  type VersionedDocument,
  type SourceId,
} from "../../document/index.ts";
import { canonicalizeJcs } from "../../forensics/index.ts";

import { applySuggestion, type Suggestion } from "./index.ts";

const NODE = newNodeId(() => "11111111-1111-4111-8111-111111111111");
const BOX = newNodeId(() => "22222222-2222-4222-8222-222222222222");
const OTHER = newNodeId(() => "33333333-3333-4333-8333-333333333333");
function sourceId(value: string): SourceId {
  if (!isSourceId(value)) throw new Error("fixture source");
  return value;
}
const SOURCE = sourceId("44444444-4444-4444-8444-444444444444");
const PASTE = "55555555-5555-4555-8555-555555555555";
const TEXT = "📚 Izmišljeni grad ima tri trga.";
const text = (value: string): InlineNodeV4 => ({ type: "text", text: value, marks: [] });
const pending = (quote = "tri trga", replacement = "četiri trga", body = TEXT): Suggestion => ({
  suggestionId: "66666666-6666-4666-8666-666666666666",
  documentId: "izmisljeni-rad",
  anchor: createTextAnchor({
    nodeId: NODE,
    nodeText: body,
    start: body.indexOf(quote),
    end: body.indexOf(quote) + quote.length,
  }),
  text: replacement,
  state: "pending",
});

function versioned(version: number, children: InlineNodeV4[]): VersionedDocument {
  const parsed = validateVersionedDocument({
    schemaVersion: version,
    nodes: [{ type: "paragraph", id: NODE, children }],
    ...(version === 1 ? {} : { sources: [] }),
  });
  if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
  return parsed.doc;
}

describe("suggestions over versioned canonical documents", () => {
  it.each([1, 2, 3, 4])("applies and verifies the exact canonical v%i result", async (version) => {
    const document = versioned(version, [text(TEXT)]);
    const before = canonicalizeJcs(document);
    const applied = applySuggestion(document, pending());
    expect(applied.ok).toBe(true);
    if (!applied.ok) throw new Error(applied.reason);
    expect(applied.document).toEqual(
      versioned(version, [text(TEXT.replace("tri trga", "četiri trga"))]),
    );
    expect(applied.change).toMatchObject({
      start: 23,
      end: 31,
      removed: "tri trga",
      inserted: "četiri trga",
    });
    expect(
      await verifyVersionedDocumentSnapshot(new TextEncoder().encode(applied.text)),
    ).toMatchObject({ ok: true, document: applied.document });
    expect(canonicalizeJcs(document)).toBe(before);
  });

  it("keeps nested paragraphs, cover, atoms, source ids and all v4 mark attributes", async () => {
    const document: CanonicalDocumentV4 = {
      schemaVersion: 4,
      sources: [
        {
          id: SOURCE,
          type: "article",
          authors: [{ kind: "organization", name: "Izmišljena ustanova" }],
          year: 2026,
          title: "Izmišljeni izvor",
          journal: "Izmišljeni časopis",
        },
      ],
      cover: { study: "Izmišljeni studij", place: "Izmišljeni grad", date: "2026." },
      nodes: [
        {
          type: "box",
          id: BOX,
          kind: "lemma",
          children: [
            {
              type: "paragraph",
              id: NODE,
              children: [
                text("📚 Izmišljeni grad ima "),
                { type: "citation", sourceId: SOURCE, locator: "12" },
                { type: "footnote", text: "Izmišljena bilješka." },
                {
                  type: "text",
                  text: "tri ",
                  marks: [
                    "underline",
                    { type: "link", href: "https://izmisljeno.invalid/a" },
                    { type: "paste", pasteId: PASTE, sourceId: SOURCE },
                  ],
                },
                { type: "text", text: "trga", marks: ["italic"] },
                { type: "inlineFormula", tex: "x" },
                text("."),
              ],
            },
          ],
        },
        {
          type: "table",
          id: OTHER,
          rows: [["Izmišljena ćelija"]],
          header: false,
          stripes: false,
          landscape: false,
        },
      ],
    };
    expect(validateVersionedDocument(document).ok).toBe(true);
    const before = canonicalizeJcs(document);
    const applied = applySuggestion(document, pending());
    if (!applied.ok) throw new Error(applied.reason);
    const expected = structuredClone(document);
    const box = expected.nodes[0]!;
    if (box.type !== "box") throw new Error("fixture");
    box.children[0]!.children.splice(3, 2, {
      type: "text",
      text: "četiri trga",
      marks: ["underline", { type: "link", href: "https://izmisljeno.invalid/a" }],
    });
    expect(applied.text).toBe(canonicalizeJcs(expected));
    expect(canonicalizeJcs(document)).toBe(before);
    expect(
      await verifyVersionedDocumentSnapshot(new TextEncoder().encode(applied.text)),
    ).toMatchObject({ ok: true });
  });

  it("merges text only when all mark attributes match", () => {
    const document = versioned(4, [
      {
        type: "text",
        text: "Izmišljeni ",
        marks: [{ type: "link", href: "https://izmisljeno.invalid/a" }],
      },
      {
        type: "text",
        text: "grad",
        marks: [{ type: "link", href: "https://izmisljeno.invalid/b" }],
      },
      { type: "text", text: ".", marks: [{ type: "link", href: "https://izmisljeno.invalid/a" }] },
    ]);
    const applied = applySuggestion(document, pending("grad", "trg", "Izmišljeni grad."));
    if (!applied.ok) throw new Error(applied.reason);
    expect(applied.document).toEqual(
      versioned(4, [
        {
          type: "text",
          text: "Izmišljeni ",
          marks: [{ type: "link", href: "https://izmisljeno.invalid/a" }],
        },
        {
          type: "text",
          text: "trg",
          marks: [{ type: "link", href: "https://izmisljeno.invalid/b" }],
        },
        {
          type: "text",
          text: ".",
          marks: [{ type: "link", href: "https://izmisljeno.invalid/a" }],
        },
      ]),
    );
  });

  it("keeps provenance on untouched fragments, never on the teacher's new words", () => {
    const marks = [
      "underline",
      { type: "paste", pasteId: PASTE, sourceId: SOURCE },
      "imported",
    ] as const;
    const document = versioned(4, [{ type: "text", text: "prije tri poslije", marks: [...marks] }]);
    const applied = applySuggestion(document, pending("tri", "četiri", "prije tri poslije"));
    if (!applied.ok) throw new Error(applied.reason);
    expect(applied.document).toEqual(
      versioned(4, [
        { type: "text", text: "prije ", marks: [...marks] },
        { type: "text", text: "četiri", marks: ["underline"] },
        { type: "text", text: " poslije", marks: [...marks] },
      ]),
    );
  });

  it.each([3, 4])("never replaces across an inline atom in v%i", (version) => {
    const document = versioned(version, [
      text("tri"),
      { type: "footnote", text: "Bilješka" },
      text(" trga"),
    ]);
    const before = canonicalizeJcs(document);
    expect(applySuggestion(document, pending("tri trga", "četiri trga", "tri trga"))).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(canonicalizeJcs(document)).toBe(before);
  });

  it.each([3, 4])("keeps atoms at both selection boundaries when removing v%i text", (version) => {
    const document = versioned(version, [
      { type: "footnote", text: "Prije" },
      text("tri trga"),
      { type: "footnote", text: "Poslije" },
    ]);
    const applied = applySuggestion(document, pending("tri trga", "", "tri trga"));
    if (!applied.ok) throw new Error(applied.reason);
    expect(applied.document).toEqual(
      versioned(version, [
        { type: "footnote", text: "Prije" },
        { type: "footnote", text: "Poslije" },
      ]),
    );
  });
});

it.each([1, 2, 3, 4, 5])(
  "requires the whole recorded context to replace a quote in v%i",
  (version) => {
    const first = "Mali vrt bio je jedina zelena površina u susjedstvu. ";
    const second = "Veliki vrt ima staklenik.";
    const original = first + second;
    const apply = (body: string, from: string) =>
      applySuggestion(versioned(version, [text(body)]), pending("vrt", "park", from));
    for (const [body, from] of [
      [second, original],
      ["Žuti vrt.", "Mali vrt."],
      ["Veliki vrt.", "Mali vrt."],
      ["Veliki vrt.", "vrt."],
      ["Veliki vrt", "vrt"],
      ["Mali vrt cvjeta.", "Mali vrt raste."],
    ] as const) {
      expect(apply(body, from)).toEqual({ ok: false, reason: "missing" });
    }
    expect(apply("vrt", "vrt")).toMatchObject({ ok: true, change: { start: 0, end: 3 } });
    const shifted = "🌻 " + original;
    const doc = versioned(version, [text(shifted)]);
    const parsed = validateVersionedDocument({
      ...doc,
      nodes: [{ type: "paragraph", id: OTHER, children: [text(second)] }, ...doc.nodes],
    });
    if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));
    const before = canonicalizeJcs(parsed.doc);
    const applied = applySuggestion(parsed.doc, pending("vrt", "park", original));
    if (!applied.ok) throw new Error(applied.reason);
    expect(applied.document.nodes[0]).toEqual(parsed.doc.nodes[0]);
    expect(applied.document.nodes[1]).toMatchObject({
      children: [text(shifted.replace("vrt", "park"))],
    });
    expect(applied.change.start).toBe(shifted.indexOf("vrt"));
    expect(canonicalizeJcs(parsed.doc)).toBe(before);
  },
);
