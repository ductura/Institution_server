import { describe, expect, it } from "vitest";

import { unquotedTerms } from "./index.ts";

// Words of the dictionary (Ductus docs/PRODUCT.md §5), in forms a faculty writes.
const WORD = "Kršenje akademskog integriteta";
const PLAIN = "Student navodi alat i svrhu.";
const item = (quote: boolean, heading: string | null, text: string) => ({ quote, heading, text });

describe("unquotedTerms (D-341)", () => {
  it("lets the word stand in a quote and nowhere else", () => {
    expect(unquotedTerms([item(true, null, WORD), item(false, "Razina 1", PLAIN)])).toEqual([]);
    expect(unquotedTerms([item(true, null, PLAIN), item(false, null, WORD)])).toEqual([
      { item: 1, field: "text" },
    ]);
  });

  it("never takes a heading for a quote", () => {
    expect(unquotedTerms([item(true, WORD, WORD)])).toEqual([{ item: 0, field: "heading" }]);
    expect(unquotedTerms([item(false, WORD, WORD)])).toEqual([
      { item: 0, field: "heading" },
      { item: 0, field: "text" },
    ]);
  });

  it("reads both languages and any writing of the word", () => {
    for (const text of ["academic integrity", "INTEGRITET", "inte\u00ADgritet"]) {
      expect(unquotedTerms([item(false, null, text)]), text).toHaveLength(1);
    }
  });
});
