// @vitest-environment node
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  CITATION_ADDED_FIELDS_V5,
  TABLE_CELL_ALIGN_FIELDS,
  TABLE_FORMULA_FIELDS,
  TABLE_LOOK_FIELDS,
  TABLE_NOTE_FIELDS,
} from "../../domain/index.ts";

import { claimHolds } from "./edit-steps-v4-replayer.ts";
import { olderRemovedRangeForms } from "./edit-steps-v4-rules.ts";

const nulls = (...names: string[]) => Object.fromEntries(names.map((name) => [name, null]));

/** A range that holds every field of every group, all empty, and `text` of the given length. */
const rangeOf = (length: number) =>
  JSON.stringify({
    content: [
      { attrs: nulls("content"), type: "footnote" },
      { attrs: nulls("level", "listStyle"), type: "bulletItem" },
      { attrs: nulls("level", "listStyle", "start"), type: "orderedItem" },
      {
        attrs: nulls("alt", "chartSource", "license", "usageRight", "wrap"),
        type: "image",
      },
      {
        attrs: nulls(
          "columnWidths",
          ...TABLE_LOOK_FIELDS,
          ...TABLE_CELL_ALIGN_FIELDS,
          ...TABLE_NOTE_FIELDS,
          ...TABLE_FORMULA_FIELDS,
        ),
        type: "table",
      },
      { attrs: nulls(...CITATION_ADDED_FIELDS_V5), type: "citation" },
      { attrs: nulls("section", "layout"), type: "heading" },
      { attrs: nulls("checked", "marker"), type: "bulletItem" },
      { attrs: nulls("highlightLines", "origin", "role", "layout"), type: "codeBlock" },
      {
        attrs: nulls("style", "layout", "definition"),
        content: [{ text: "a".repeat(length), type: "text" }],
        type: "paragraph",
      },
    ],
  });

const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/** The claim as the replayer runs it; `parts` is where other requests get a turn. */
const check = (canonical: string, recorded: string) => {
  const run = claimHolds(5, { canonical, recorded });
  let parts = 0;
  let next = run.next();
  while (!next.done) {
    parts += 1;
    next = run.next();
  }
  return { holds: next.value, parts };
};

describe("the forms of a removed range", () => {
  it("does not grow past its ceiling without a decision", () => {
    // Another independent group doubles this: list it with the newest fields instead.
    expect([...olderRemovedRangeForms(5, rangeOf(1))].length).toBeLessThanOrEqual(831);
  });

  it("accepts a correct record of a very large deletion and bounds a wrong one", () => {
    const range = rangeOf(1_500_000);
    let last = "";
    for (const form of olderRemovedRangeForms(5, range)) last = form;

    expect(check(range, sha256(range))).toEqual({ holds: true, parts: 1 });
    // The form tried last is accepted too, whatever the size of the range.
    expect(check(range, sha256(last)).holds).toBe(true);
    const wrong = check(range, "f".repeat(64));
    expect(wrong.holds).toBe(false);
    // One part for each form and one for the range as it is.
    expect(wrong.parts).toBeLessThanOrEqual(832);
  }, 120_000);
});
