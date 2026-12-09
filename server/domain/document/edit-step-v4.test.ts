import { describe, expect, it } from "vitest";

import { EDIT_STEP_FORMAT_V3, EDIT_STEP_FORMAT_V4, parseEditSteps } from "./edit-step.ts";

/**
 * The reader of `ductus-edit-steps-v4` (KR-V4-SRV; docs/contracts/
 * document-schema-v4.md §9 and §12 classes 61 to 63, the parts the step alone
 * decides). The replay's part is in server/external/storage/
 * edit-steps-v4-replayer.test.ts. Invented ids and filler text only.
 */

const T1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000003";
const P1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000009";
const PASTE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const HASH = "0".repeat(64);

const v4 = (...steps: unknown[]) => parseEditSteps(EDIT_STEP_FORMAT_V4, steps);
const insert = (content: unknown[], extra: object = {}) => ({
  stepType: "replace",
  from: 1,
  to: 1,
  slice: { content, ...extra },
});
const table = (nodeId: string | null, over: object = {}) => ({
  type: "table",
  attrs: {
    nodeId,
    rows: [["Grad", "Udio"]],
    header: true,
    stripes: false,
    landscape: false,
    ...over,
  },
});
const refused = (result: ReturnType<typeof v4>) => (result.ok ? "accepted" : result.code);

describe("ductus-edit-steps-v4 reader (§9)", () => {
  it("reads text with marks with and without attributes, and every v4 atom", () => {
    const result = v4(
      insert([
        {
          type: "text",
          text: "Dio",
          marks: [
            { type: "bold" },
            { type: "highlight", attrs: { color: "#f2d24b" } },
            { type: "paste", attrs: { pasteId: PASTE } },
          ],
        },
        { type: "inlineFormula", tex: "x^{2}" },
        { type: "footnote", text: "Izmišljeno." },
      ]),
    );
    expect(result.ok).toBe(true);
    // The answer is a sorted copy: the canonical form of the step.
    expect(JSON.stringify(result.ok && result.steps[0])).toBe(
      JSON.stringify({
        from: 1,
        slice: {
          content: [
            {
              marks: [
                { type: "bold" },
                { attrs: { color: "#f2d24b" }, type: "highlight" },
                { attrs: { pasteId: PASTE }, type: "paste" },
              ],
              text: "Dio",
              type: "text",
            },
            { tex: "x^{2}", type: "inlineFormula" },
            { text: "Izmišljeno.", type: "footnote" },
          ],
        },
        stepType: "replace",
        to: 1,
      }),
    );
  });

  it("judges every field and mark by the document's rules (§2 to §5)", () => {
    expect(refused(v4(insert([table(null, { rows: [] })])))).toBe("invalid_value");
    expect(refused(v4(insert([table(null, { headerFill: "#FFFFFF" })])))).toBe("invalid_value");
    expect(
      refused(
        v4(insert([{ type: "text", text: "a", marks: [{ type: "lang", attrs: { lang: "EN" } }] }])),
      ),
    ).toBe("invalid_mark");
    expect(
      refused(v4(insert([{ type: "text", text: "a", marks: [{ type: "sup" }, { type: "sub" }] }]))),
    ).toBe("invalid_mark");
    expect(
      refused(v4(insert([{ type: "text", text: "a", marks: [{ type: "bold", attrs: {} }] }]))),
    ).toBe("unknown_field");
    expect(refused(v4(insert([{ type: "text", text: "a", marks: [{ type: "link" }] }])))).toBe(
      "missing_field",
    );
    expect(refused(v4(insert([{ type: "box", attrs: { nodeId: null, kind: "fact" } }])))).toBe(
      "invalid_value",
    );
    expect(refused(v4(insert([table(null, { colour: "red" })])))).toBe("unknown_field");
  });

  it("refuses a node where v4 does not allow it", () => {
    const formulaInHeading = {
      type: "heading",
      attrs: { nodeId: null, level: 1 },
      content: [{ type: "inlineFormula", tex: "x" }],
    };
    expect(refused(v4(insert([formulaInHeading])))).toBe("invalid_node");
    const boldCode = {
      type: "codeBlock",
      attrs: { nodeId: null },
      content: [{ type: "text", text: "x", marks: [{ type: "bold" }] }],
    };
    expect(refused(v4(insert([boldCode])))).toBe("invalid_node");
    const tableInBox = {
      type: "box",
      attrs: { nodeId: null, kind: "remark" },
      content: [table(null)],
    };
    expect(refused(v4(insert([tableInBox])))).toBe("invalid_node");
    // v3 knows none of it (class 47 for steps).
    expect(refused(parseEditSteps(EDIT_STEP_FORMAT_V3, [insert([table(null)])]))).toBe(
      "invalid_node",
    );
  });

  it("class 61: a block atom changes as one replace with its id and the hash", () => {
    const change = {
      stepType: "replace",
      from: 4,
      to: 5,
      removedSha256: HASH,
      slice: { content: [table(T1, { stripes: true })] },
    };
    expect(v4(change).ok).toBe(true);
    const bare = Object.fromEntries(
      Object.entries(change).filter(([key]) => key !== "removedSha256"),
    );
    expect(refused(v4(bare))).toBe("missing_field");
    // A new block of any other slice has no id (owner decision 3).
    expect(refused(v4(insert([table(T1), table(null)])))).toBe("new_block_has_id");
  });

  it("class 62: paste and imported never come or go by a mark step", () => {
    for (const stepType of ["addMark", "removeMark"]) {
      expect(refused(v4({ stepType, from: 1, to: 2, mark: { type: "imported" } }))).toBe(
        "invalid_mark",
      );
      const paste = { type: "paste", attrs: { pasteId: PASTE } };
      expect(refused(v4({ stepType, from: 1, to: 2, mark: paste }))).toBe("invalid_mark");
    }
    const lang = { type: "lang", attrs: { lang: "de" } };
    expect(v4({ stepType: "addMark", from: 1, to: 2, mark: lang }).ok).toBe(true);
    expect(
      refused(
        v4({ stepType: "addMark", from: 1, to: 2, mark: { type: "lang", attrs: { lang: "e" } } }),
      ),
    ).toBe("invalid_mark");
  });

  it("class 63: three replaceAround forms, a box wrapped, unwrapped or changed", () => {
    const box = (nodeId: string | null) => ({
      content: [{ type: "box", attrs: { nodeId, kind: "lemma" } }],
    });
    const around = (over: object) => ({
      stepType: "replaceAround",
      from: 4,
      to: 10,
      structure: true,
      ...over,
    });
    expect(v4(around({ gapFrom: 4, gapTo: 10, insert: 1, slice: box(null) })).ok).toBe(true);
    expect(v4(around({ gapFrom: 5, gapTo: 9, insert: 0 })).ok).toBe(true);
    expect(v4(around({ gapFrom: 5, gapTo: 9, insert: 1, slice: box(T1) })).ok).toBe(true);
    // A wrap makes a new box; any other gap is no form of v4.
    expect(refused(v4(around({ gapFrom: 4, gapTo: 10, insert: 1, slice: box(T1) })))).toBe(
      "invalid_slice",
    );
    expect(refused(v4(around({ gapFrom: 6, gapTo: 9, insert: 1, slice: box(null) })))).toBe(
      "invalid_position",
    );
    expect(refused(v4(around({ gapFrom: 5, gapTo: 9, insert: 0, slice: box(null) })))).toBe(
      "invalid_slice",
    );
    // A block atom changes by replace (§9 t. 3), never by replaceAround.
    expect(
      refused(v4(around({ gapFrom: 5, gapTo: 9, insert: 1, slice: { content: [table(T1)] } }))),
    ).toBe("invalid_slice");
  });

  it("reads coverSet with a valid cover and refuses an invalid one (§7, §9 t. 7)", () => {
    expect(v4({ stepType: "coverSet", cover: { place: "Zagreb" } }).ok).toBe(true);
    expect(v4({ stepType: "coverSet", removedSha256: HASH }).ok).toBe(true);
    expect(refused(v4({ stepType: "coverSet", cover: {} }))).toBe("invalid_value");
    expect(refused(v4({ stepType: "coverSet", cover: { title: "Rad" } }))).toBe("invalid_value");
    expect(refused(v4({ stepType: "coverSet", removedSha256: "x" }))).toBe("invalid_removed_hash");
  });

  it("opens a slice at most to the depth of a paragraph in a box", () => {
    const para = (nodeId: string | null) => ({ type: "paragraph", attrs: { nodeId } });
    const split = {
      stepType: "replace",
      from: 3,
      to: 3,
      structure: true,
      slice: {
        content: [
          { type: "box", attrs: { nodeId: T1, kind: "proof" }, content: [para(P1), para(null)] },
        ],
        openStart: 2,
        openEnd: 2,
      },
    };
    expect(v4(split).ok).toBe(true);
    expect(refused(v4({ ...split, slice: { ...split.slice, openStart: 3 } }))).toBe(
      "invalid_slice",
    );
    // One node open on both sides at every depth brings only its text.
    const single = {
      ...split,
      slice: {
        content: [{ type: "box", attrs: { nodeId: T1, kind: "proof" }, content: [para(P1)] }],
        openStart: 2,
        openEnd: 2,
      },
    };
    expect(refused(v4(single))).toBe("not_canonical");
  });

  it("keeps ProseMirror's paragraph variant group when reading an Enter split", () => {
    const split = (variantGroup: string | null) => ({
      ...insert(
        [
          { type: "paragraph", attrs: { nodeId: T1, variantGroup } },
          { type: "paragraph", attrs: { nodeId: null, variantGroup } },
        ],
        { openStart: 1, openEnd: 1 },
      ),
      structure: true,
    });
    const assignId = { stepType: "attr", pos: 2, attr: "nodeId", value: P1 };

    for (const variantGroup of [null, PASTE]) {
      const replace = split(variantGroup);
      expect(v4(replace, assignId)).toEqual({ ok: true, steps: [replace, assignId] });
    }
    expect(refused(v4(split("not-a-uuid"), assignId))).toBe("invalid_value");
  });

  it("reads the optional list level (§2.3) and refuses one out of range", () => {
    const split = (type: string, level: unknown) => ({
      ...insert(
        [
          { type, attrs: { nodeId: T1, level } },
          { type, attrs: { nodeId: null, level } },
        ],
        { openStart: 1, openEnd: 1 },
      ),
      structure: true,
    });
    const assignId = { stepType: "attr", pos: 2, attr: "nodeId", value: P1 };
    for (const type of ["bulletItem", "orderedItem"]) {
      for (const level of [null, 0, 1, 2]) {
        const replace = split(type, level);
        expect(v4(replace, assignId)).toEqual({ ok: true, steps: [replace, assignId] });
      }
      for (const level of [-1, 3, 1.5, "1"]) {
        expect(refused(v4(split(type, level), assignId))).toBe("invalid_value");
      }
    }
    // Only list items have a level.
    expect(refused(v4(split("quote", 1), assignId))).toBe("unknown_field");
  });

  it("keeps the byte limit of every format", () => {
    const big = "a".repeat(2_097_152);
    expect(refused(v4(insert([{ type: "text", text: big }])))).toBe("too_large");
  });
});
