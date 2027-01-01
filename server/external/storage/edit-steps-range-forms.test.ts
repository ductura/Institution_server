// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  CITATION_ADDED_FIELDS_V5,
  TABLE_CELL_ALIGN_FIELDS,
  TABLE_FORMULA_FIELDS,
  TABLE_LOOK_FIELDS,
  TABLE_NOTE_FIELDS,
} from "../../domain/index.ts";

import { MAX_RANGE_FORM_CHARACTERS, olderRemovedRangeForms } from "./edit-steps-v4-rules.ts";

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

const count = (range: string) => {
  let forms = 0;
  let characters = 0;
  for (const form of olderRemovedRangeForms(5, range)) {
    forms += 1;
    characters += form.length;
  }
  return { forms, characters };
};

describe("the forms of a removed range", () => {
  it("does not grow past its ceiling without a decision", () => {
    // Another independent group doubles this: list it with the newest fields instead.
    expect(count(rangeOf(1)).forms).toBeLessThanOrEqual(831);
  });

  it("hashes a bounded number of characters for a large range", () => {
    const small = count(rangeOf(1));
    const large = count(rangeOf(1_900_000));
    expect(large.forms).toBeLessThan(small.forms);
    expect(large.characters).toBeLessThan(MAX_RANGE_FORM_CHARACTERS * 1.1);
  });
});
