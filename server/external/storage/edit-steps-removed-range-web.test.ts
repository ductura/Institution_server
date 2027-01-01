// @vitest-environment node
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { canonicalizeJcs, type EvidenceEventV3, type JcsJsonValue } from "../../domain/index.ts";

import { createEditStepsV4Replayer, createEditStepsV5Replayer } from "./edit-steps-v4-replayer.ts";
import { editStepsV4Schema, editStepsV5Schema } from "./edit-steps-v4-rules.ts";

/**
 * A removed range is signed over the JSON of the client's own schema
 * (document-schema-v4.md §9 t. 4). The browser's editor has no `content` of a
 * footnote (v4 and v5) and no `level` of a list item (v4), so its range has no
 * such key where the server's schema writes `null`. Invented text only.
 */

const P = "aaaaaaaa-0000-4000-8000-000000000001";
const ITEM = "aaaaaaaa-0000-4000-8000-000000000002";
const BOX = "aaaaaaaa-0000-4000-8000-000000000003";
const HASH = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";

const text = (value: string) => ({ type: "text", text: value, marks: [] });
const note = (value: string) => ({ type: "footnote", text: value });
type Json = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: Json[];
};

const VERSIONS = [
  { version: 4, replayer: createEditStepsV4Replayer(), schema: editStepsV4Schema() },
  { version: 5, replayer: createEditStepsV5Replayer(), schema: editStepsV5Schema() },
] as const;

/** Optional attributes of the server's schema which the browser's editor does not have. */
const NOT_IN_THE_BROWSER = {
  4: ["bulletItem.level", "footnote.content", "orderedItem.level"],
  5: [
    "box.numbering",
    "box.title",
    "crossReference.form",
    "footnote.content",
    "footnote.id",
    "table.align",
    "table.columnAligns",
    "table.rowHeights",
    "table.widthPercent",
  ],
};

describe.each(VERSIONS)(
  "a range the browser signed, v$version",
  ({ version, replayer, schema }) => {
    const missing = NOT_IN_THE_BROWSER[version];
    const load = (...nodes: object[]) =>
      replayer.load({ schemaVersion: version, nodes, sources: [] } as unknown as JcsJsonValue);
    const work = () =>
      load(
        {
          type: "paragraph",
          id: P,
          children: [text("Prije "), note("Bilješka."), text(" poslije.")],
        },
        { type: "bulletItem", id: ITEM, children: [text("Stavka "), note("Druga.")] },
      );
    type State = ReturnType<typeof load>;

    /** The range as a schema without the fields `without` writes it. */
    function signed(state: State, from: number, to: number, without: readonly string[]): string {
      const range = structuredClone(state.doc.slice(from, to).toJSON()) as { content: Json[] };
      const strip = (node: Json): void => {
        for (const name of Object.keys(node.attrs ?? {})) {
          if (without.includes(`${node.type}.${name}`)) delete node.attrs![name];
        }
        node.content?.forEach(strip);
      };
      range.content.forEach(strip);
      return createHash("sha256")
        .update(canonicalizeJcs(range as unknown as JcsJsonValue))
        .digest("hex");
    }
    const remove = (state: State, from: number, to: number, removedSha256: string) =>
      replayer.apply(state, {
        sequence: 1,
        source: "editor",
        steps: [{ stepType: "replace", from, to, removedSha256 }],
        beforeDocumentHash: HASH,
        afterDocumentHash: HASH,
      } as unknown as EvidenceEventV3);

    it.each([
      ["the footnote alone", 7, 8],
      ["text with the footnote", 3, 12],
      ["from one block into the next", 5, 22],
    ])("is taken: %s", (_name, from, to) => {
      const state = work();
      const web = signed(state, from, to, missing);
      expect(web).not.toBe(signed(state, from, to, []));
      const expected = state.doc.replace(from, to, state.doc.slice(0, 0));
      expect(remove(state, from, to, web).doc.eq(expected)).toBe(true);
      // The server's own spelling stays valid.
      expect(remove(state, from, to, signed(state, from, to, [])).doc.eq(expected)).toBe(true);
    });

    it("is taken: a whole list item, and a footnote inside a box", () => {
      const state = work();
      const start = state.doc.firstChild!.nodeSize;
      const end = state.doc.content.size;
      expect(remove(state, start, end, signed(state, start, end, missing)).doc.childCount).toBe(1);

      const box = load(
        { type: "paragraph", id: P, children: [] },
        {
          type: "box",
          id: BOX,
          kind: "remark",
          children: [{ type: "paragraph", id: ITEM, children: [text("U okviru"), note("Treća.")] }],
        },
      );
      const size = box.doc.content.size;
      expect(remove(box, 2, size, signed(box, 2, size, missing)).doc.childCount).toBe(1);
    });

    it("is refused when it names other content", () => {
      const state = work();
      const other = load(
        {
          type: "paragraph",
          id: P,
          children: [text("Prije "), note("Bilješke."), text(" poslije.")],
        },
        { type: "bulletItem", id: ITEM, children: [text("Stavka "), note("Druga.")] },
      );
      for (const without of [[], missing]) {
        expect(() => remove(state, 3, 12, signed(other, 3, 12, without))).toThrow(
          /removed_range_hash/,
        );
      }
    });

    it("is refused when it leaves out a content the footnote holds", () => {
      const formatted = {
        ...note("Bilješka."),
        content: [{ marks: ["italic"], text: "Bilješka.", type: "text" }],
      };
      const state = load({ type: "paragraph", id: P, children: [text("Prije "), formatted] });
      expect(() => remove(state, 7, 8, signed(state, 7, 8, ["footnote.content"]))).toThrow(
        /removed_range_hash/,
      );
      expect(() => remove(state, 7, 8, signed(state, 7, 8, []))).not.toThrow();
    });

    it("one schema wrote it: the field is left out of every footnote or of none", () => {
      const state = work();
      const range = structuredClone(state.doc.slice(7, state.doc.content.size).toJSON()) as {
        content: Json[];
      };
      delete range.content[0]!.content![0]!.attrs!.content;
      const mixed = createHash("sha256")
        .update(canonicalizeJcs(range as unknown as JcsJsonValue))
        .digest("hex");
      expect(() => remove(state, 7, state.doc.content.size, mixed)).toThrow(/removed_range_hash/);
    });

    it("the list of missing fields names real optional attributes of this schema", () => {
      for (const name of missing) {
        const [type, field] = name.split(".") as [string, string];
        expect(schema.nodes[type]!.spec.attrs![field]).toEqual({ default: null });
      }
    });
  },
);

it("the level of a list item is left out only in v4: the browser's v5 schema has it", () => {
  const replayer = createEditStepsV5Replayer();
  const state = replayer.load({
    schemaVersion: 5,
    nodes: [
      { type: "paragraph", id: P, children: [] },
      { type: "orderedItem", id: ITEM, children: [text("Stavka")] },
    ],
    sources: [],
  } as unknown as JcsJsonValue);
  const range = structuredClone(state.doc.slice(2, state.doc.content.size).toJSON()) as {
    content: Json[];
  };
  delete range.content[0]!.attrs!.level;
  const removedSha256 = createHash("sha256")
    .update(canonicalizeJcs(range as unknown as JcsJsonValue))
    .digest("hex");
  expect(() =>
    replayer.apply(state, {
      sequence: 1,
      source: "editor",
      steps: [{ stepType: "replace", from: 2, to: state.doc.content.size, removedSha256 }],
      beforeDocumentHash: HASH,
      afterDocumentHash: HASH,
    } as unknown as EvidenceEventV3),
  ).toThrow(/removed_range_hash/);
});
