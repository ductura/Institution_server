import { describe, expect, it } from "vitest";

import { shareWithout } from "./share.ts";

// PODUDARNOST-IZUZIMANJE-SRV: the share after a source is left out. Invented text.
const TEXT = "Jedan dva tri četiri pet šest sedam osam devet deset.\nLiteratura";
const at = (from: string, to: string) => ({
  start: TEXT.indexOf(from),
  end: TEXT.indexOf(to) + to.length,
});
const match = (sourceId: string, from: string, to: string, category = "uncited") => ({
  sourceId,
  category: category as "uncited",
  ...at(from, to),
  same: [at(from, to)],
  words: 0,
  source: null,
  copy: null,
});
const REPORT = {
  text: TEXT,
  percent: 60,
  matchedWords: 6,
  countedWords: 10,
  // a: jedan to četiri; b: tri to šest; c is cited as it should be, so it never counted.
  matches: [
    match("a", "Jedan", "četiri"),
    match("b", "tri", "šest"),
    match("c", "sedam", "osam", "correctly-cited"),
  ],
  notCompared: [{ kind: "bibliography" as const, ...at("Literatura", "Literatura") }],
};
const without = (...ids: string[]) => shareWithout(REPORT, new Set(ids));

describe("shareWithout", () => {
  it("is the share of the report while nothing in it is excluded", () => {
    expect(without()).toEqual({ percent: 60, matchedWords: 6 });
    expect(without("izvor-kojeg-nema")).toEqual({ percent: 60, matchedWords: 6 });
  });

  it("takes away only the words that no other source has", () => {
    expect(without("a")).toEqual({ percent: 40, matchedWords: 4 });
    expect(without("b")).toEqual({ percent: 40, matchedWords: 4 });
    expect(without("a", "b")).toEqual({ percent: 0, matchedWords: 0 });
  });

  it("changes nothing for a passage that was cited as it should be", () => {
    expect(without("c")).toEqual({ percent: 60, matchedWords: 6 });
  });

  it("counts no word twice when one source has it in two places", () => {
    const report = { ...REPORT, matches: [...REPORT.matches, match("a", "Jedan", "dva")] };
    expect(shareWithout(report, new Set(["a"]))).toEqual({ percent: 40, matchedWords: 4 });
  });

  it("does not round a small share to 0", () => {
    expect(shareWithout({ ...REPORT, countedWords: 10_000 }, new Set(["a"])).percent).toBe(0.1);
  });
});
