import { describe, expect, it } from "vitest";

import {
  facultyFormatOf,
  LEKTA_CATALOG,
  lektaRulesOf,
  tableLinesOf,
  THREE_LINES,
} from "../../../server/domain/index.ts";

describe("the lines of tables by faculty (TABLICA-WORD-SRV)", () => {
  it.each(Object.entries(THREE_LINES))("%s has a source its package names", (id, source) => {
    expect(Object.keys(LEKTA_CATALOG)).toContain(id);
    const rules = lektaRulesOf(id)!;
    expect(JSON.stringify(rules)).toContain(`data/sources/${source}`);
    expect(facultyFormatOf(id, rules).tableLines).toBe("three");
  });

  it("keeps every line for the rest", () => {
    // Asks for the upright lines in so many words, and one that says nothing.
    for (const id of ["bak-zavrsni", "fpzg-politologija-diplomski"])
      expect(facultyFormatOf(id, lektaRulesOf(id)!).tableLines).toBe("grid");
    expect(tableLinesOf("constructor")).toBe("grid");
  });
});
