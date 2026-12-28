// A field no record can hold: its entry is refused, the rest of the file is read as before. Invented data only.
import { describe, expect, it, vi } from "vitest";

import { MAX_COMBINING_MARKS } from "../text/index.ts";

import { parseBibliography, parseBibliographyRecords } from "./index.ts";

const MARKS = "\u0301".repeat(MAX_COMBINING_MARKS + 1);
const LONG = "a".repeat(5000);
const entry = (key: string, fields: string) =>
  `@book{${key}, ${fields}, publisher={Naklada}, address={Zagreb}, year={2020}}\n`;
const GOOD = [
  entry("prvi", "title={S\u030cuma}, author={Horvat, Ana}"),
  entry("zadnji", "title={Rijeka}, author={Novak, Iva}"),
] as const;
const fileWith = (middle: string) => `${GOOD[0]}${middle}${GOOD[1]}`;

const read = (text: string) => {
  const records = parseBibliographyRecords("bibtex", text);
  const sources = parseBibliography("bibtex", text, "2026-01-01");
  if (!records.ok || !sources.ok) throw new Error("the file was not read");
  const titles = [
    records.entries.map(({ draft }) => draft.title),
    sources.entries.map(({ entry }) => entry.draft.title),
  ];
  return [records, sources].map(({ rejected }, at) => ({
    titles: titles[at],
    reasons: rejected.map(({ reason }) => reason),
  }));
};

describe("a BibTeX field over the limits", () => {
  it.each([
    ["title", `title={x${MARKS}}, author={Horvat, Ana}`],
    ["title written in LaTeX", `title={{x}${MARKS}}, author={Horvat, Ana}`],
    ["long title", `title={${LONG}}, author={Horvat, Ana}`],
    ["family name", `title={Naslov}, author={x${MARKS}, Ana}`],
    ["given name", `title={Naslov}, author={Horvat, x${MARKS}}`],
    ["organization", `title={Naslov}, author={{x${MARKS}}}`],
    ["later author", `title={Naslov}, author={Horvat, Ana and ${LONG}, Iva and Novak, Iva}`],
  ])("refuses only its own entry (%s)", (_name, fields) => {
    const expected = { titles: ["Šuma", "Rijeka"], reasons: ["invalid_record"] };
    expect(read(fileWith(entry("los", fields)))).toEqual([expected, expected]);
  });

  it("reads the longest title written with separate marks", () => {
    const title = "\u03B1\u0313\u0300\u0345".repeat(1000);
    const expected = { titles: ["Šuma", "\u1F82".repeat(1000), "Rijeka"], reasons: [] };
    const file = fileWith(entry("dug", `title={${title}}, author={Horvat, Ana}`));
    expect(read(file)).toEqual([expected, expected]);
  });

  it("is not normalized", () => {
    const spy = vi.spyOn(String.prototype, "normalize");
    read(fileWith(entry("los", `title={x${MARKS}}, author={${LONG}, Ana}`)));
    const longest = Math.max(...spy.mock.contexts.map((text) => String(text).length));
    spy.mockRestore();
    expect(longest).toBeLessThan(MAX_COMBINING_MARKS);
  });

  it("changes nothing for the route that does not keep it", () => {
    const fields = `title={Naslov}, author={Horvat, Ana}, series={x${MARKS}}`;
    expect(read(fileWith(entry("niz", fields)))).toEqual([
      { titles: ["Šuma", "Rijeka"], reasons: ["invalid_record"] },
      { titles: ["Šuma", "Naslov", "Rijeka"], reasons: [] },
    ]);
  });
});
