import { describe, expect, it } from "vitest";

import { validateVersionedDocument } from "./validate.ts";
import { documentWordCount } from "./word-count.ts";
import { unmetWordRange } from "./word-range.ts";

// IDE-F3-SRV-PREDAJA-BLOK: the word range of a version against the count of
// the submitted revision. Invented text only.

const P = "11111111-1111-4111-8111-111111111111";

describe("unmetWordRange", () => {
  it("refuses a count below word_min and above word_max with the bound and the count", () => {
    expect(unmetWordRange(9, { wordMin: 10, wordMax: null })).toEqual([
      { rule: "word_min", required: 10, actual: 9 },
    ]);
    expect(unmetWordRange(21, { wordMin: null, wordMax: 20 })).toEqual([
      { rule: "word_max", required: 20, actual: 21 },
    ]);
    expect(unmetWordRange(0, { wordMin: 1, wordMax: 20 })).toEqual([
      { rule: "word_min", required: 1, actual: 0 },
    ]);
  });

  it("meets a count equal to either bound", () => {
    expect(unmetWordRange(10, { wordMin: 10, wordMax: 20 })).toEqual([]);
    expect(unmetWordRange(20, { wordMin: 10, wordMax: 20 })).toEqual([]);
    expect(unmetWordRange(15, { wordMin: 15, wordMax: 15 })).toEqual([]);
  });

  it("has no bound when both are null", () => {
    expect(unmetWordRange(0, { wordMin: null, wordMax: null })).toEqual([]);
    expect(unmetWordRange(1_000_000, { wordMin: null, wordMax: null })).toEqual([]);
  });

  it("does not count footnote words: the count is the editor's documentWordCount", () => {
    const outcome = validateVersionedDocument({
      schemaVersion: 3,
      sources: [],
      nodes: [
        {
          type: "paragraph",
          id: P,
          children: [
            { type: "text", text: "Prva druga", marks: [] },
            { type: "footnote", text: "Ove riječi u fusnoti se ne broje." },
          ],
        },
      ],
    });
    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    const words = documentWordCount(outcome.doc);
    expect(words).toBe(2);
    expect(unmetWordRange(words, { wordMin: 3, wordMax: null })).toEqual([
      { rule: "word_min", required: 3, actual: 2 },
    ]);
    expect(unmetWordRange(words, { wordMin: null, wordMax: 2 })).toEqual([]);
  });
});
