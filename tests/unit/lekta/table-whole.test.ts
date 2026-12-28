import { describe, expect, it } from "vitest";

import {
  facultyFormatOf,
  LEKTA_CATALOG,
  lektaRulesOf,
  tableWholeOf,
  WHOLE_TABLES,
} from "../../../server/domain/index.ts";
import { pageSetupOf } from "../../../server/downloads/index.ts";

describe("a whole table by faculty (TABLICA-CIJELA)", () => {
  it.each(Object.entries(WHOLE_TABLES))(
    "%s has a source its package names",
    (id, { asks, source }) => {
      expect(Object.keys(LEKTA_CATALOG)).toContain(id);
      const rules = lektaRulesOf(id)!;
      expect(JSON.stringify(rules)).toContain(`data/sources/${source}`);
      const format = facultyFormatOf(id, rules);
      expect(format.tableWhole).toBe(asks);
      // An advice gives the same page as a rule.
      expect(pageSetupOf(format).tableWhole).toBe(true);
    },
  );

  it("leaves the pages of the rest as they were", () => {
    for (const id of ["fpzg-politologija-diplomski", "oss-zavrsni"]) {
      const format = facultyFormatOf(id, lektaRulesOf(id)!);
      expect(format.tableWhole).toBeNull();
      expect(pageSetupOf(format)).not.toHaveProperty("tableWhole");
    }
    expect(tableWholeOf("constructor")).toBeNull();
  });
});
