// ARH-S9c: an imported file may hold a character PostgreSQL cannot store. It
// goes from its field; the entry and the rest of the file stay.
import { describe, expect, it } from "vitest";

import { parseBibliography, type ImportFormat } from "./index.ts";

const FILES: readonly (readonly [ImportFormat, (title: string) => string])[] = [
  ["bibtex", (t) => `@book{a, author = {Horvat, Marta${t}}, title = {Vrt${t}}, year = {2020}}`],
  ["ris", (t) => `TY  - BOOK\nAU  - Horvat, Marta${t}\nTI  - Vrt${t}\nPY  - 2020\nER  - \n`],
  [
    "csl-json",
    (t) =>
      JSON.stringify([
        {
          id: "a",
          type: "book",
          title: `Vrt${t}`,
          author: [{ family: "Horvat", given: `Marta${t}` }],
          issued: { "date-parts": [[2020]] },
        },
      ]),
  ],
];

describe("a character the database cannot store", () => {
  it.each(FILES)("goes from its field in %s and the entry stays", (format, file) => {
    const clean = parseBibliography(format, file(""), "2026-12-11");
    expect(JSON.stringify(clean)).toContain("Vrt");
    for (const bad of ["\u0000", "\ud800", "\udc00"]) {
      expect(parseBibliography(format, file(bad), "2026-12-11")).toEqual(clean);
    }
  });

  it.each(FILES)("leaves a whole pair in %s", (format, file) => {
    const parsed = parseBibliography(format, file(" \u{1F600}"), "2026-12-11");
    expect(JSON.stringify(parsed)).toContain("Vrt \u{1F600}");
  });
});
