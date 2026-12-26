import { describe, expect, it } from "vitest";

import { compareWithCatalogue, normalizeForComparison, type StoredSource } from "./existence.ts";

const stored: StoredSource = {
  record: {
    title: "Uvod u politologiju",
    year: 2019,
    authors: [{ kind: "person", family: "Šoljan", given: "Ana" }],
  },
};
const catalogue = {
  title: "Uvod u politologiju: osnove",
  authors: [{ name: "Ana Soljan", family: "Soljan" }],
  year: 2019,
};

describe("compareWithCatalogue", () => {
  it("finds a source whose title (with subtitle), author (no accents) and year agree", () => {
    expect(compareWithCatalogue(stored, catalogue)).toEqual({ status: "found", differences: [] });
  });

  it("says not found when the catalogue has no record", () => {
    expect(compareWithCatalogue(stored, null)).toEqual({ status: "not_found", differences: [] });
  });

  it("names each part that differs and nothing else", () => {
    const other = { ...catalogue, title: "Drugi naslov", year: 2001 };
    expect(compareWithCatalogue(stored, other)).toEqual({
      status: "mismatch",
      differences: ["title", "year"],
    });
    const author = { ...catalogue, authors: [{ name: "Ivo Ivić", family: "Ivić" }] };
    expect(compareWithCatalogue(stored, author).differences).toEqual(["author"]);
  });

  it("does not compare the year of an undated source or a record without one", () => {
    const undated = { title: "Uvod u politologiju", authors: stored.record.authors ?? [] };
    expect(compareWithCatalogue({ record: undated }, { ...catalogue, year: 1990 }).status).toBe(
      "found",
    );
    const noYear = { title: catalogue.title, authors: catalogue.authors };
    expect(compareWithCatalogue(stored, noYear).status).toBe("found");
  });

  it("claims no author difference when the catalogue lists no authors", () => {
    expect(compareWithCatalogue(stored, { ...catalogue, authors: [] }).status).toBe("found");
  });

  it("matches a multi-word family name against a full name without a family field", () => {
    const spanish: StoredSource = {
      ...stored,
      record: {
        ...stored.record,
        authors: [{ kind: "person", family: "de la Fuente", given: "Ana" }],
      },
    };
    const answer = { ...catalogue, authors: [{ name: "Ana de la Fuente" }] };
    expect(compareWithCatalogue(spanish, answer).status).toBe("found");
  });

  it("matches an organization by name", () => {
    const org: StoredSource = {
      ...stored,
      record: { ...stored.record, authors: [{ kind: "organization", name: "Eurostat" }] },
    };
    const answer = { ...catalogue, authors: [{ name: "Eurostat (EU)" }] };
    expect(compareWithCatalogue(org, answer).status).toBe("found");
  });

  it("compares an organization on word boundaries: a short name is not a part of a longer word", () => {
    const org = (name: string): StoredSource => ({
      ...stored,
      record: { ...stored.record, authors: [{ kind: "organization", name }] },
    });
    const answer = { ...catalogue, authors: [{ name: "Eurostat" }] };
    expect(compareWithCatalogue(org("EU"), answer)).toEqual({
      status: "mismatch",
      differences: ["author"],
    });
    expect(compareWithCatalogue(org("Eurostat"), answer).status).toBe("found");
    const several = { ...catalogue, authors: [{ name: "European Commission EU" }] };
    expect(compareWithCatalogue(org("EU"), several).status).toBe("found");
  });

  it("normalizes accents, case and punctuation", () => {
    expect(normalizeForComparison("  Đurđević, M.-A. ")).toBe("durdevic m a");
  });
});
