// LEKTA-PRAVILA-PRI-PREDAJI (DAN-1671; attack plan Ductus#2082, 4): a submitted work keeps its page
// only while the same rules give the same page. The hash covers the page of every profile of the
// first release, as the exports lay it out. When it changes, works already submitted change too:
// that needs a decision, not a new hash.
import { createHash } from "node:crypto";

import { expect, it } from "vitest";

import {
  facultyFormatOf,
  LEKTA_CATALOG,
  LEKTA_FIRST_RELEASE,
  LEKTA_HISTORY,
  lektaRulesOf,
  THREE_LINES,
  WHOLE_TABLES,
} from "../../../server/domain/index.ts";
import { pageSetupOf } from "../../../server/downloads/index.ts";

const pages = (id: string) => {
  const rules = lektaRulesOf(id, LEKTA_FIRST_RELEASE);
  if (rules === null) return null;
  const format = facultyFormatOf(id, rules);
  return { general: pageSetupOf(format), word: pageSetupOf(format, "word") };
};

it("lays out every profile of the first release as it did when works were submitted", () => {
  const ids = [
    ...new Set([
      ...Object.keys(LEKTA_CATALOG),
      ...LEKTA_HISTORY.flatMap((entry) => Object.keys(entry.profiles)),
    ]),
  ].sort();
  // Named exception, decided 2026-12-25 (TABLICA-WORD-SRV): the works of the profiles in THREE_LINES
  // get three table lines, because their faculties ask for them and no real work was submitted yet.
  // Nothing else of a page changes. After version 1 of the printing is locked (DAN-1684) such a
  // change needs a new version.
  // Second named exception, of the same day and for the same reason (TABLICA-CIJELA): a table that
  // fits a page stays whole on it for the profiles in WHOLE_TABLES.
  // Third named exception, owner's decision of 2026-12-31 (no old works, ductura/.github#383): where
  // the margins rule is not verified, the verified rulebook margins print. Eight profiles change:
  // efzg-seminarski and the seven ffos ones.
  // Both hold only while there is no real submitted work. Once the lock of the printing version is in
  // there are no more exceptions, and the lock has to be in before the first students (D-339).
  const three = new Set<string>();
  const whole = new Set<string>();
  const all = ids.flatMap((id) => {
    const page = pages(id);
    if (page === null) return [];
    const [general, word] = [page.general, page.word].map(({ tableLines, tableWhole, ...rest }) => {
      if (tableLines === "three") three.add(id);
      if (tableWhole === true) whole.add(id);
      return rest;
    });
    return [[id, { general, word }]];
  });
  expect([...three]).toEqual(Object.keys(THREE_LINES).sort());
  expect([...whole]).toEqual(Object.keys(WHOLE_TABLES).sort());
  expect(all).toHaveLength(479);
  expect(pages("fpzg-politologija-diplomski")).toMatchInlineSnapshot(`
    {
      "general": {
        "heightTwips": 16838,
        "marginTwips": 1418,
        "text": {
          "font": "Times New Roman",
          "halfPoints": 24,
          "line": 360,
        },
        "widthTwips": 11906,
      },
      "word": {
        "heightTwips": 16838,
        "layout": {
          "numberPosition": "center",
          "numberStart": "intro",
          "romanFront": true,
        },
        "marginTwips": 1418,
        "text": {
          "font": "Times New Roman",
          "halfPoints": 24,
          "line": 360,
        },
        "widthTwips": 11906,
      },
    }
  `);
  expect(createHash("sha256").update(JSON.stringify(all)).digest("hex")).toMatchInlineSnapshot(
    `"5fe639cdbfe1849fd05a82ecdc41d3145d31af81cd9096b4da0e4319777db413"`,
  );
});
