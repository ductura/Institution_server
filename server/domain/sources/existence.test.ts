import { describe, expect, it } from "vitest";

import {
  looksDomestic,
  referenceQuery,
  titleSimilarity,
  verdictFromCandidates,
  verdictFromDoi,
  type CatalogueCandidate,
  type ReferenceToCheck,
} from "./index.ts";

// Everything here is invented.
const REFERENCE: ReferenceToCheck = {
  title: "Uvod u izmišljenu sociologiju",
  authors: ["Izmišljić"],
  year: 2019,
};
const candidate = (title: string, year?: number): CatalogueCandidate => ({
  title,
  authors: [{ name: "Ivo Izmišljić", family: "Izmišljić" }],
  ...(year !== undefined && { year }),
});

describe("titleSimilarity", () => {
  it("is 1 for the same title, ignoring case, accents and punctuation", () => {
    expect(
      titleSimilarity("Uvod u izmišljenu sociologiju", "UVOD u izmisljenu, sociologiju!"),
    ).toBe(1);
  });
  it("is 0 for an empty or one-letter text and low for another title", () => {
    expect(titleSimilarity("", "abc")).toBe(0);
    expect(titleSimilarity("a", "b")).toBe(0);
    expect(titleSimilarity("Uvod u izmišljenu sociologiju", "Kvantna kromodinamika")).toBeLessThan(
      0.4,
    );
  });
});

describe("referenceQuery", () => {
  it("carries only the title, the family names and the year", () => {
    expect(referenceQuery({ ...REFERENCE, publisher: "Tajna naklada", place: "Tajnograd" })).toBe(
      "Uvod u izmišljenu sociologiju Izmišljić 2019",
    );
  });
  it("drops control characters, collapses spaces and is cut at 300 characters", () => {
    const query = referenceQuery({ title: `a\u0000b\n\n${"x".repeat(400)}`, authors: [] })!;
    expect(query.length).toBeLessThanOrEqual(300);
    expect(query).toMatch(/^a b x/u);
  });
  it("is null without a usable title", () => {
    expect(referenceQuery({ title: "  ab ", authors: ["X"] })).toBeNull();
  });
});

describe("verdictFromCandidates", () => {
  it("finds the same work", () => {
    const result = verdictFromCandidates(REFERENCE, [
      candidate("Nešto drugo", 2000),
      candidate("Uvod u izmišljenu sociologiju", 2019),
    ]);
    expect(result).toEqual({
      verdict: "found",
      score: 1,
      matchedTitle: "Uvod u izmišljenu sociologiju",
    });
  });
  it("is probable for a close title and gives a year within one a small bonus", () => {
    const close = "Uvod u izmišljenu sociologiju: povijest, metode i teorije";
    const plain = verdictFromCandidates(REFERENCE, [candidate(close, 2005)]);
    const near = verdictFromCandidates(REFERENCE, [candidate(close, 2020)]);
    expect(plain.verdict).toBe("probable");
    expect(near.score! - plain.score!).toBeCloseTo(0.05);
  });
  it("says not_found, never anything about fabrication, when nothing matches", () => {
    const result = verdictFromCandidates(REFERENCE, [candidate("Kvantna kromodinamika", 2019)]);
    expect(result.verdict).toBe("not_found");
    expect(JSON.stringify(result)).not.toMatch(/izmišljen(?!u)|fabricat|fake|lažn/iu);
  });
  it("says not_found for an empty candidate list", () => {
    expect(verdictFromCandidates(REFERENCE, [])).toEqual({ verdict: "not_found", score: 0 });
  });
  it("sends a missed domestic source to a manual check", () => {
    const domestic = { title: "Zbornik radova o izmišljenom selu", authors: ["Novak"] };
    expect(looksDomestic(domestic)).toBe(true);
    expect(verdictFromCandidates(domestic, [])).toEqual({ verdict: "not_indexed", score: 0 });
  });
  it("does not take a hint inside a longer word", () => {
    expect(looksDomestic({ title: "Splitting the atom", authors: [] })).toBe(false);
  });
  it("is unchecked without a usable title", () => {
    expect(verdictFromCandidates({ title: "", authors: [] }, [candidate("Bilo što")])).toEqual({
      verdict: "unchecked",
    });
  });
});

describe("verdictFromDoi", () => {
  it("is found or not_found", () => {
    expect(verdictFromDoi(true).verdict).toBe("found");
    expect(verdictFromDoi(false).verdict).toBe("not_found");
  });
});
