import { describe, expect, it } from "vitest";

import { REVISION_ZERO_V5_JCS, type JcsJsonValue } from "../../domain/index.ts";
import { createEditStepsV5Replayer } from "./edit-steps-v4-replayer.ts";
import { editStepsV5Schema } from "./edit-steps-v4-rules.ts";
import { isLektaRangeWithinTextblock } from "./lekta-range.ts";

const schema = editStepsV5Schema();
const paragraph = (text: string) =>
  schema.node("paragraph", null, text ? schema.text(text) : undefined);

describe("Lekta replacement positions in the previous document", () => {
  it("allows a range inside one paragraph and insertions at its boundaries", () => {
    const doc = schema.node("doc", null, [paragraph("abc"), paragraph(""), paragraph("abc")]);

    expect(isLektaRangeWithinTextblock(doc, 1, 4)).toBe(true);
    expect(isLektaRangeWithinTextblock(doc, 1, 1)).toBe(true);
    expect(isLektaRangeWithinTextblock(doc, 4, 4)).toBe(true);
    expect(isLektaRangeWithinTextblock(doc, 6, 6)).toBe(true);
    expect(isLektaRangeWithinTextblock(doc, 8, 11)).toBe(true);
  });

  it("rejects crossing a paragraph boundary, even between identical paragraphs", () => {
    const doc = schema.node("doc", null, [paragraph("abc"), paragraph("abc")]);

    expect(isLektaRangeWithinTextblock(doc, 4, 6)).toBe(false);
    expect(isLektaRangeWithinTextblock(doc, 1, 9)).toBe(false);
    expect(isLektaRangeWithinTextblock(doc, 4, 5)).toBe(false);
    expect(isLektaRangeWithinTextblock(doc, 5, 5)).toBe(false);
  });

  it("uses textblock positions inside a box and preserves UTF-16 boundaries after inline atoms", () => {
    const first = schema.node("paragraph", null, [
      schema.text("a"),
      schema.node("inlineFormula", { tex: "x" }),
      schema.text("😀", [schema.mark("bold")]),
      schema.text("b"),
    ]);
    const doc = schema.node(
      "doc",
      null,
      schema.node("box", { kind: "note" }, [first, paragraph("z")]),
    );

    expect(isLektaRangeWithinTextblock(doc, 4, 6)).toBe(true);
    expect(isLektaRangeWithinTextblock(doc, 4, 5)).toBe(false);
    expect(isLektaRangeWithinTextblock(doc, 5, 6)).toBe(false);
    expect(isLektaRangeWithinTextblock(doc, 5, 5)).toBe(false);
    expect(isLektaRangeWithinTextblock(doc, 7, 9)).toBe(false);
    expect(isLektaRangeWithinTextblock(doc, 1, 1)).toBe(false);
  });

  it.each([
    [0, 0],
    [-1, 2],
    [3, 2],
    [2, 6],
    [2, 2.5],
    [2.5, 3],
    ["1", 2],
    [1, undefined],
    [Number.NaN, 2],
    [1, Number.POSITIVE_INFINITY],
  ])("rejects invalid coordinates %s to %s", (from, to) => {
    const doc = schema.node("doc", null, paragraph("abc"));

    expect(isLektaRangeWithinTextblock(doc, from, to)).toBe(false);
  });

  it("checks a later event against the state left by earlier replayed events", () => {
    const replayer = createEditStepsV5Replayer();
    const zero = replayer.load(JSON.parse(REVISION_ZERO_V5_JCS) as JcsJsonValue);
    const insert = (state: typeof zero, sequence: number, text: string) =>
      replayer.apply(state, {
        sequence,
        source: "editor",
        steps: [
          { stepType: "replace", from: 1, to: 1, slice: { content: [{ type: "text", text }] } },
        ],
        beforeDocumentHash: "0".repeat(64),
        afterDocumentHash: "0".repeat(64),
      });

    const first = insert(zero, 1, "abc");
    const second = insert(first, 2, "😀");

    expect(isLektaRangeWithinTextblock(first.doc, 2, 3)).toBe(true);
    expect(isLektaRangeWithinTextblock(second.doc, 2, 3)).toBe(false);
    expect(isLektaRangeWithinTextblock(second.doc, 1, 3)).toBe(true);
  });
});
