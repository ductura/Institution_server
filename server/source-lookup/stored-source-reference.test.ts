// R-8: what a check of a stored source asks about. Every source is invented.
import { describe, expect, it } from "vitest";

import { storedSourceReference } from "./stored-source-reference.ts";

const PERSON = { kind: "person", family: "Izmišljeni", given: "Autor" };
const BOOK = {
  id: "00000000-0000-4000-8000-00000000c0b1",
  type: "book",
  authors: [PERSON, { kind: "organization", name: "Izmišljeno  društvo" }],
  year: 2019,
  title: "  Izmišljena\u0000 knjiga\n o vrtovima ",
  place: "Izmišljeni grad",
  publisher: "Izmišljena naklada",
  isbn: "9780000000000",
  url: "https://example.invalid/knjiga",
};

describe("storedSourceReference", () => {
  it("keeps the title, authors and year, and never the place, publisher, ISBN or address", () => {
    expect(storedSourceReference(BOOK, null)).toEqual({
      title: "Izmišljena knjiga o vrtovima",
      authors: "Izmišljeni, Autor; Izmišljeno društvo",
      year: "2019",
    });
  });

  it("adds the DOI, the journal of an article and the book of a chapter", () => {
    const doi = "10.5555/izmisljeno";
    expect(
      storedSourceReference({ type: "article", title: "Rad", journal: "Časopis" }, doi),
    ).toEqual({ doi, title: "Rad", container: "Časopis" });
    expect(
      storedSourceReference({ type: "chapter", title: "Poglavlje", bookTitle: "Knjiga" }, null),
    ).toEqual({ title: "Poglavlje", container: "Knjiga" });
    expect(
      storedSourceReference({ ...BOOK, journal: "x", bookTitle: "y" }, null),
    ).not.toHaveProperty("container");
  });

  it("asks about a web source only by its DOI, and about nothing without a title", () => {
    expect(storedSourceReference({ type: "web", title: "Stranica" }, null)).toBeNull();
    expect(storedSourceReference({ type: "web", title: "Stranica" }, "nije doi")).toBeNull();
    expect(storedSourceReference({ type: "web", title: "Stranica" }, "10.5555/a1")).toEqual({
      doi: "10.5555/a1",
      title: "Stranica",
    });
    expect(storedSourceReference({ type: "book", title: " \n" }, null)).toBeNull();
    expect(storedSourceReference({ type: "book" }, null)).toBeNull();
  });

  it("cuts to the bounds of the check, authors by whole names", () => {
    const many = Array.from({ length: 200 }, () => ({ family: "Izmišljeni" }));
    const reference = storedSourceReference(
      { type: "article", title: "a".repeat(2000), journal: "b".repeat(900), authors: many },
      null,
    );
    expect(reference?.title).toHaveLength(1000);
    expect(reference?.container).toHaveLength(500);
    expect(reference?.authors?.length).toBeLessThanOrEqual(1000);
    expect(new Set(reference?.authors?.split("; "))).toEqual(new Set(["Izmišljeni"]));
  });

  it.each([999, 10_000, 2019.5, "2019", null, undefined])("leaves out the year %j", (year) => {
    expect(storedSourceReference({ ...BOOK, year }, null)).not.toHaveProperty("year");
  });

  it("does not fail on authors of another shape", () => {
    for (const authors of [null, "Autor", [null, 3, {}, { family: 7 }]]) {
      expect(storedSourceReference({ ...BOOK, authors }, null)).not.toHaveProperty("authors");
    }
  });
});
