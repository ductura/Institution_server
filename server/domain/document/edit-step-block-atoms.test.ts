import { describe, expect, it } from "vitest";

import { BLOCK_ATOM_TYPES_V4, parseEditStepsV4, parseEditStepsV5 } from "./edit-step.ts";

/**
 * EVID-ATOM-BLOKOVI-SRV: an atom of a block (`BLOCK_ATOM_TYPES_V4`) is read in
 * two spellings, its fields in `attrs` or flat as the browser writes them
 * (docs/contracts/document-schema-v4.md §9 t. 1), and both give the same step.
 * Invented ids and filler text only.
 */

const T1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000003";
const ATTACHMENT = "bbbbbbbb-bbbb-4bbb-8bbb-000000000001";
const HASH = "0".repeat(64);

/** Every field of each atom, and one field with a value no version takes. */
const ATOMS: Record<string, { fields: Record<string, unknown>; bad: Record<string, unknown> }> = {
  table: {
    fields: {
      rows: [
        ["Grad", "Udio"],
        ["Izmišljeni", "12"],
      ],
      header: true,
      stripes: false,
      landscape: false,
      headerFill: "#ffffff",
      title: "Izmišljena tablica",
      source: "Izmišljeni izvor",
    },
    bad: { rows: [] },
  },
  image: {
    fields: {
      align: "center",
      landscape: false,
      widthPercent: 50,
      attachmentId: ATTACHMENT,
      attachmentSha256: HASH,
      title: "Izmišljena slika",
    },
    bad: { widthPercent: 0 },
  },
  formula: { fields: { tex: "x^{2}" }, bad: { tex: "" } },
  pageBreak: { fields: {}, bad: { nodeId: "nije-id" } },
};

const nested = (type: string, nodeId: string | null, over: object = {}) => ({
  type,
  attrs: { nodeId, ...ATOMS[type]!.fields, ...over },
});
const flat = (type: string, nodeId: string | null, over: object = {}) => ({
  type,
  nodeId,
  ...ATOMS[type]!.fields,
  ...over,
});
const insert = (node: unknown) => ({
  stepType: "replace",
  from: 1,
  to: 1,
  slice: { content: [node] },
});
const change = (node: unknown) => ({
  stepType: "replace",
  from: 4,
  to: 5,
  removedSha256: HASH,
  slice: { content: [node] },
});

it("has a vector for every atom of a block", () => {
  expect(Object.keys(ATOMS).sort()).toEqual([...BLOCK_ATOM_TYPES_V4].sort());
});

describe.each([
  ["v4", parseEditStepsV4],
  ["v5", parseEditStepsV5],
] as const)("atoms of a block in %s steps", (_, parse) => {
  const refused = (step: unknown) => {
    const result = parse([step]);
    return result.ok ? "accepted" : `${result.code} ${result.path}`;
  };
  const at = "$[0].slice.content[0]";

  describe.each(Object.keys(ATOMS))("%s", (type) => {
    it("reads the flat and the attrs spelling as the same step, new and changed", () => {
      for (const [step, id] of [
        [insert, null],
        [change, T1],
      ] as const) {
        const read = parse([step(nested(type, id))]);
        expect(read).toEqual({ ok: true, steps: [step(nested(type, id))] });
        expect(parse([step(flat(type, id))])).toEqual(read);
      }
    });

    it("leaves the given step as it was", () => {
      const step = insert(flat(type, null));
      const before = JSON.stringify(step);
      expect(parse([step]).ok).toBe(true);
      expect(JSON.stringify(step)).toBe(before);
    });

    it("refuses an unknown field in either spelling, and the two mixed", () => {
      expect(refused(insert(flat(type, null, { boja: "crvena" })))).toMatch(/^unknown_field /);
      expect(refused(insert(nested(type, null, { boja: "crvena" })))).toMatch(/^unknown_field /);
      expect(refused(insert({ ...nested(type, null), nodeId: null }))).toMatch(/^unknown_field /);
      expect(refused(insert({ ...flat(type, null), attrs: {} }))).toMatch(/^unknown_field /);
      expect(refused(insert({ ...flat(type, null), content: [] }))).toMatch(/^unknown_field /);
    });

    it("judges a flat field, a missing one and the id as in attrs", () => {
      const { bad } = ATOMS[type]!;
      expect(refused(insert(flat(type, null, bad)))).not.toBe("accepted");
      expect(refused(insert(flat(type, null, bad)))).toBe(refused(insert(nested(type, null, bad))));
      const withoutId = { type, ...ATOMS[type]!.fields };
      expect(refused(insert(withoutId))).toBe(`missing_field ${at}.attrs.nodeId`);
      // A new block has no id, whichever way it is written.
      const two = { ...insert(null), slice: { content: [flat(type, T1), flat(type, null)] } };
      expect(refused(two)).toBe(`new_block_has_id ${at}.attrs.nodeId`);
    });
  });

  it("takes only an atom of a block flat, never a block with content", () => {
    for (const block of [
      { type: "paragraph", nodeId: null },
      { type: "heading", nodeId: null, level: 1 },
      { type: "codeBlock", nodeId: null },
      { type: "box", nodeId: null, kind: "remark" },
    ]) {
      expect(refused(insert(block))).not.toBe("accepted");
    }
  });
});
