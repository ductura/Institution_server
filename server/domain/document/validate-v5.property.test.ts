import { fc, test } from "@fast-check/vitest";
import { describe, expect } from "vitest";

import { canonicalizeJcs } from "../forensics/index.ts";
import { validateVersionedDocument, type ValidationError } from "./validate.ts";
import { validateDocumentV4, validateDocumentV5 } from "./validate-v4.ts";

/**
 * Properties of document v5 against v4 (docs/contracts/document-schema-v5.md
 * §1 and §12, ED-OGL-POPISI-SRV): any valid v4 document relabelled 5 is a
 * valid v5 document with the same bytes; validation is idempotent; a v4
 * document with a field or mark of v5 is refused; and over any broken v4
 * document both versions give exactly the same errors. Generated content only.
 */

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Node = Record<string, Json>;

const id = (i: number) => `${i.toString(16).padStart(8, "0")}-2222-4222-8222-222222222222`;
const MARK_SETS: Json[][] = [
  [],
  ["bold"],
  ["italic"],
  ["bold", "italic"],
  ["underline"],
  ["sup"],
  ["sub"],
  ["bold", { color: "#f2d24b", type: "highlight" }],
  [{ lang: "en", type: "lang" }],
  [{ href: "https://primjer.invalid/a", type: "link" }],
  ["imported"],
];
const word = fc.constantFrom("Grad", "rijeka", "č", "Ž", " ", "1", "\u{1F600}", "x y");

/** Text runs and atoms, adjacent runs with the same marks merged, so the result is valid. */
const inline = (atoms: boolean) =>
  fc
    .array(
      fc.oneof(
        fc.tuple(word, fc.nat(MARK_SETS.length - 1)).map(([text, m]) => ({ text, m })),
        ...(atoms
          ? [
              fc.constantFrom<Node>(
                { type: "inlineFormula", tex: "x^{2}" },
                { type: "footnote", text: "Bilješka" },
                { type: "crossReference", targetId: id(999) },
              ),
            ]
          : []),
      ),
      { maxLength: 4 },
    )
    .map((items) => {
      const out: Node[] = [];
      for (const item of items) {
        if (!("m" in item)) {
          out.push(item);
          continue;
        }
        const marks = MARK_SETS[item.m as number]!;
        const last = out.at(-1);
        if (last?.type === "text" && JSON.stringify(last.marks) === JSON.stringify(marks)) {
          last.text = `${last.text as string}${item.text}`;
        } else out.push({ type: "text", text: item.text as string, marks: [...marks] });
      }
      return out;
    });

const TABLE: Node = {
  type: "table",
  rows: [
    ["Grad", "Udio"],
    ["Izmišljeni Grad", "12 %"],
  ],
  header: true,
  stripes: false,
  landscape: false,
};
const IMAGE: Node = {
  type: "image",
  widthPercent: 60,
  align: "left",
  landscape: false,
  title: "Graf",
};
const CHART: Node = { kind: "line", tableId: id(888), tableSha256: "0a".repeat(32) };

const PICTURE: Node = {
  ...IMAGE,
  attachmentId: "ffffffff-ffff-4fff-8fff-ffffffffffff",
  attachmentSha256: "0".repeat(64),
};

const level = fc.option(fc.constantFrom(0, 1, 2), { nil: undefined });
const block = fc.oneof(
  fc.record({ children: inline(true), vg: fc.boolean() }).map(({ children, vg }) => ({
    type: "paragraph",
    children,
    ...(vg ? { variantGroup: id(777) } : {}),
  })),
  fc.record({
    type: fc.constant("heading"),
    level: fc.constantFrom(1, 2, 3),
    children: inline(false),
  }),
  fc
    .record({ type: fc.constantFrom("bulletItem", "orderedItem"), level, children: inline(true) })
    .map(({ level: l, ...rest }) => (l === undefined ? rest : { ...rest, level: l })),
  fc.record({ type: fc.constant("quote"), children: inline(true) }),
  fc.record({
    type: fc.constant("codeBlock"),
    children: fc.constantFrom<Json[]>([], [{ type: "text", text: "x = 1\ny", marks: [] }]),
  }),
  fc.record({ type: fc.constant("formula"), tex: fc.constantFrom("a+b", "\\frac{1}{2}") }),
  fc.record({ type: fc.constant("pageBreak") }),
  fc.constantFrom(TABLE, IMAGE).map((node) => structuredClone(node)),
  fc.record({
    type: fc.constant("box"),
    kind: fc.constantFrom("definition", "proof", "remark"),
    children: fc.array(inline(true), { minLength: 1, maxLength: 2 }),
  }),
);

/** A valid v4 document: blocks with unique ids, a box's paragraphs included. */
const v4Document = fc.array(block, { minLength: 1, maxLength: 5 }).map((blocks) => {
  let next = 0;
  const nodes = blocks.map((b): Node => {
    const own = { ...b, id: id((next += 1)) } as Node;
    if (b.type !== "box") return own;
    const paragraphs = (b.children as Json[][]).map((children) => ({
      type: "paragraph",
      id: id((next += 1)),
      children,
    }));
    return { ...own, children: paragraphs };
  });
  return { schemaVersion: 4, sources: [], nodes } as Node;
});

const as5 = (doc: Node): Node => ({ ...structuredClone(doc), schemaVersion: 5 });
const errorsOf = (outcome: { ok: true } | { ok: false; errors: readonly ValidationError[] }) =>
  outcome.ok ? [] : outcome.errors.map((error) => [error.path, error.code]);

/** Every path below the top level, as a list of keys. */
function paths(value: Json, at: (string | number)[] = []): (string | number)[][] {
  if (value === null || typeof value !== "object") return [at];
  const keys = Array.isArray(value) ? value.map((_, i) => i) : Object.keys(value);
  return [at, ...keys.flatMap((key) => paths((value as never)[key], [...at, key]))];
}
const JUNK: Json[] = [null, -1, 1.5, "", "x", true, [], {}];

describe("document v5 against v4 (properties)", () => {
  test.prop([v4Document])("a valid v4 document relabelled 5 is v5, with the same bytes", (doc) => {
    expect(validateDocumentV4(doc).ok).toBe(true);
    const outcome = validateDocumentV5(as5(doc));
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(canonicalizeJcs(outcome.doc)).toBe(canonicalizeJcs(as5(doc)));
    expect(validateVersionedDocument(as5(doc))).toEqual(outcome);
    // Idempotent: the answer read again is the same answer.
    expect(validateDocumentV5(structuredClone(outcome.doc))).toEqual(outcome);
  });

  test.prop([v4Document, fc.nat(), fc.nat(9), fc.integer({ min: 3, max: 8 })])(
    "a v4 document with a field or mark of v5 is refused, and valid relabelled 5",
    (doc, at, kind, deep) => {
      const changed = structuredClone(doc);
      const nodes = changed.nodes as Node[];
      const target = nodes[at % nodes.length]!;
      const index = at % nodes.length;
      let expected: [string, string];
      if (kind <= 1) {
        // align or indent on a top-level paragraph, made one if it is not.
        const paragraph: Node = { type: "paragraph", id: target.id!, children: [] };
        const field = kind === 0 ? { align: "justify" } : { indent: 2 };
        nodes[index] = { ...paragraph, ...field };
        expected = [`$.nodes[${index}].${Object.keys(field)[0]}`, "UNKNOWN_FIELD"];
      } else if (kind === 2) {
        nodes[index] = { type: "quote", id: target.id!, children: [] };
        (nodes[index]!.children as Json[]).push({ type: "text", text: "a", marks: ["strike"] });
        expected = [`$.nodes[${index}].children[0].marks[0]`, "MARK_INVALID"];
      } else if (kind >= 4) {
        // The optional table and image fields (§2.4 to §2.7, §2.28 and §2.29).
        const [base, field]: [Node, Node] =
          kind === 4
            ? [TABLE, { columnWidths: [100 - deep, 100 + deep] }]
            : [
                kind > 7 ? PICTURE : IMAGE,
                [
                  { alt: "Graf" },
                  { wrap: true },
                  { chartSource: CHART },
                  { scale: { width: deep, unit: "mm" } },
                  {
                    annotations: [
                      { kind: "number", color: "red", at: { x: 0, y: 0 }, value: deep },
                    ],
                  },
                ][kind - 5]!,
              ];
        nodes[index] = { ...base, id: target.id!, ...field };
        expected = [`$.nodes[${index}].${Object.keys(field)[0]}`, "UNKNOWN_FIELD"];
      } else {
        nodes[index] = { type: "orderedItem", id: target.id!, level: deep, children: [] };
        expected = [`$.nodes[${index}].level`, "LIST_LEVEL_INVALID"];
      }
      expect(errorsOf(validateDocumentV4(changed))).toEqual([expected]);
      expect(validateDocumentV5(as5(changed)).ok).toBe(true);
    },
  );

  test.prop([v4Document, fc.nat(), fc.nat(JUNK.length - 1)])(
    "over a broken v4 document both versions give exactly the same errors",
    (doc, at, junk) => {
      const broken = structuredClone(doc) as Json;
      const candidates = paths(broken).filter(
        (path) => path.length > 0 && path[0] !== "schemaVersion",
      );
      const path = candidates[at % candidates.length]!;
      let parent = broken as Record<string | number, Json>;
      for (const key of path.slice(0, -1)) parent = parent[key] as Record<string | number, Json>;
      parent[path.at(-1)!] = structuredClone(JUNK[junk]!);
      const v4 = errorsOf(validateDocumentV4(broken));
      const v5 = errorsOf(validateDocumentV5(as5(broken as Node)));
      expect(v5).toEqual(v4);
    },
  );
});
