import { describe, expect, it } from "vitest";

import {
  EDIT_STEP_FORMAT_V4,
  EDIT_STEP_FORMAT_V5,
  parseEditSteps,
  parseEditStepsV5,
} from "./edit-step.ts";

/**
 * The reader of `ductus-edit-steps-v5` (ED-OGL-POPISI-SRV; docs/contracts/
 * document-schema-v5.md §9): the v4 format over the fields and the mark of v5.
 * The replay of v5 comes in a later step. Invented ids and filler text only.
 */

const T1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000003";
const P1 = "aaaaaaaa-aaaa-4aaa-8aaa-000000000009";
const PASTE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";

const v4 = (...steps: unknown[]) => parseEditSteps(EDIT_STEP_FORMAT_V4, steps);
const v5 = (...steps: unknown[]) => parseEditSteps(EDIT_STEP_FORMAT_V5, steps);
const refused = (result: { ok: boolean; code?: string }) => (result.ok ? "accepted" : result.code);
const insert = (content: unknown[], extra: object = {}) => ({
  stepType: "replace",
  from: 1,
  to: 1,
  slice: { content, ...extra },
});
/** A split of a block into the block and a new one, both with `attrs`. */
const split = (type: string, attrs: object) => ({
  ...insert(
    [
      { type, attrs: { nodeId: T1, ...attrs } },
      { type, attrs: { nodeId: null, ...attrs } },
    ],
    { openStart: 1, openEnd: 1 },
  ),
  structure: true,
});
const assignId = { stepType: "attr", pos: 2, attr: "nodeId", value: P1 };
/** ProseMirror's setNodeMarkup over a block: a replaceAround of form markup (§9 t. 5). */
const markup = (type: string, attrs: object) => ({
  stepType: "replaceAround",
  from: 4,
  to: 10,
  gapFrom: 5,
  gapTo: 9,
  insert: 1,
  structure: true,
  slice: { content: [{ type, attrs: { nodeId: T1, ...attrs } }] },
});
/** A text run of a slice; a run without marks leaves `marks` out. */
const text = (marks: unknown[]) =>
  marks.length === 0 ? { type: "text", text: "Primjer" } : { type: "text", text: "Primjer", marks };

describe("ductus-edit-steps-v5 reader (§9)", () => {
  it("is read by parseEditSteps and by its own entry alike", () => {
    const step = insert([text([{ type: "strike" }])]);
    expect(v5(step)).toEqual(parseEditStepsV5([step]));
    expect(v5(step).ok).toBe(true);
    expect(refused(parseEditSteps("ductus-edit-steps-v6", [step]))).toBe("unsupported_format");
  });

  it("reads a paragraph's align and indent, null as absent, in a split and as markup", () => {
    for (const align of [null, "left", "center", "right", "justify"]) {
      const step = split("paragraph", { align, indent: null, variantGroup: null });
      expect(v5(step, assignId)).toEqual({ ok: true, steps: [step, assignId] });
      expect(v5(markup("paragraph", { align, indent: null, variantGroup: null })).ok).toBe(true);
    }
    for (const indent of [null, 0, 1, 5]) {
      const step = split("paragraph", { align: null, indent, variantGroup: null });
      expect(v5(step, assignId)).toEqual({ ok: true, steps: [step, assignId] });
      expect(v5(markup("paragraph", { align: null, indent, variantGroup: null })).ok).toBe(true);
    }
    // ProseMirror may also leave an attribute out of attrs; the document form is the same.
    expect(v5(markup("paragraph", {})).ok).toBe(true);
  });

  it("refuses a bad align or indent with invalid_value at the attribute", () => {
    for (const align of ["LEFT", "centre", "", 1, true]) {
      expect(v5(markup("paragraph", { align }))).toEqual({
        ok: false,
        code: "invalid_value",
        path: "$[0].slice.content[0].attrs.align",
      });
    }
    for (const indent of [-1, 6, 1.5, "1", true, -0]) {
      expect(v5(markup("paragraph", { indent }))).toEqual({
        ok: false,
        code: "invalid_value",
        path: "$[0].slice.content[0].attrs.indent",
      });
    }
  });

  it("takes align and indent on a paragraph only, a paragraph in a box too", () => {
    for (const type of ["bulletItem", "orderedItem", "quote", "codeBlock"]) {
      expect(refused(v5(markup(type, { align: "center" })))).toBe("unknown_field");
      expect(refused(v5(markup(type, { indent: 1 })))).toBe("unknown_field");
    }
    expect(refused(v5(markup("heading", { level: 1, align: "center" })))).toBe("unknown_field");
    const boxed = insert([
      {
        type: "box",
        attrs: { nodeId: null, kind: "remark" },
        content: [
          {
            type: "paragraph",
            attrs: { nodeId: null, align: "justify", indent: 2, variantGroup: null },
            content: [text([])],
          },
        ],
      },
    ]);
    expect(v5(boxed).ok).toBe(true);
  });

  it("reads a list level 0 to 8 and refuses one out of range", () => {
    for (const type of ["bulletItem", "orderedItem"]) {
      for (const level of [null, 0, 2, 3, 8]) {
        const step = split(type, { level });
        expect(v5(step, assignId)).toEqual({ ok: true, steps: [step, assignId] });
        expect(v5(markup(type, { level })).ok).toBe(true);
      }
      for (const level of [-1, 9, 1.5, "1", -0]) {
        expect(refused(v5(split(type, { level }), assignId))).toBe("invalid_value");
      }
    }
    expect(refused(v5(split("quote", { level: 1 }), assignId))).toBe("unknown_field");
  });

  it("reads strike in a slice and in addMark and removeMark, in its canonical place", () => {
    const marks = [{ type: "bold" }, { type: "underline" }, { type: "strike" }, { type: "sup" }];
    expect(v5(insert([text(marks)])).ok).toBe(true);
    for (const stepType of ["addMark", "removeMark"]) {
      expect(v5({ stepType, from: 1, to: 2, mark: { type: "strike" } }).ok).toBe(true);
    }
    expect(refused(v5(insert([text([{ type: "strike" }, { type: "underline" }])])))).toBe(
      "invalid_mark",
    );
    expect(refused(v5(insert([text([{ type: "strike" }, { type: "strike" }])])))).toBe(
      "invalid_mark",
    );
    expect(refused(v5(insert([text([{ type: "strike", attrs: {} }])])))).toBe("unknown_field");
  });

  it("keeps strike out of a code block and a footnote's content", () => {
    const code = {
      type: "codeBlock",
      attrs: { nodeId: null },
      content: [{ type: "text", text: "x", marks: [{ type: "strike" }] }],
    };
    expect(refused(v5(insert([code])))).toBe("invalid_node");
    const footnote = {
      type: "footnote",
      text: "Izmišljeno.",
      content: [{ type: "text", text: "Izmišljeno.", marks: ["strike"] }],
    };
    expect(refused(v5(insert([footnote])))).toBe("invalid_node");
  });

  it("keeps the rules of v4: provenance never by a mark step", () => {
    for (const stepType of ["addMark", "removeMark"]) {
      expect(refused(v5({ stepType, from: 1, to: 2, mark: { type: "imported" } }))).toBe(
        "invalid_mark",
      );
      const paste = { type: "paste", attrs: { pasteId: PASTE } };
      expect(refused(v5({ stepType, from: 1, to: 2, mark: paste }))).toBe("invalid_mark");
    }
  });
});

describe("ductus-edit-steps-v4 refuses what v5 adds", () => {
  it("refuses align and indent as unknown fields", () => {
    expect(refused(v4(markup("paragraph", { align: "center" })))).toBe("unknown_field");
    expect(refused(v4(markup("paragraph", { indent: 1 })))).toBe("unknown_field");
    expect(refused(v4(markup("paragraph", { align: null })))).toBe("unknown_field");
  });

  it("refuses strike and a list level above 2", () => {
    expect(refused(v4(insert([text([{ type: "strike" }])])))).toBe("invalid_mark");
    expect(refused(v4({ stepType: "addMark", from: 1, to: 2, mark: { type: "strike" } }))).toBe(
      "invalid_mark",
    );
    expect(refused(v4(split("bulletItem", { level: 3 }), assignId))).toBe("invalid_value");
  });
});
