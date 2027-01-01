import { describe, expect, it } from "vitest";

import {
  assignYearSuffixes,
  CitationInputError,
  CitationStyleError,
  formatCitationInText,
  formatBibliographyEntry,
  formatInText,
  normalizePages,
  parseCitationStyle,
  sortBibliography,
  type BookSource,
  type Person,
  type Source,
} from "./index.ts";
import fpzgConfig from "./fpzg/citation.json" with { type: "json" };

// The style comes from its file, as the institution record reads it (M2.12-P02).
const style = parseCitationStyle(fpzgConfig);

const person = (family: string, given: string): Person => ({ kind: "person", family, given });

const book = (authors: Person[], year: number, title = "Naslov"): BookSource => ({
  type: "book",
  authors,
  year,
  title,
  place: "Zagreb",
  publisher: "Nakladnik",
});

// Examples from the FPZG Upute (2013./2015.) as recorded in Lekta fpzg.json.
describe("FPZG examples from Lekta", () => {
  it("formats the book entry exactly", () => {
    const siber: BookSource = {
      type: "book",
      authors: [person("Šiber", "Ivan")],
      year: 2003,
      title: "Politički marketing",
      place: "Zagreb",
      publisher: "Politička kultura",
    };
    expect(formatBibliographyEntry(siber, style)).toBe(
      "Šiber, Ivan (2003) Politički marketing. Zagreb: Politička kultura.",
    );
  });

  it("formats single-author in-text citation with a colon before the page", () => {
    expect(formatInText(book([person("Becker", "Howard")], 2007), style, "9")).toBe(
      "(Becker, 2007: 9)",
    );
  });

  it("joins two authors with „i“", () => {
    const source = book([person("Swanson", "David"), person("Mancini", "Paolo")], 1996);
    expect(formatInText(source, style, "9")).toBe("(Swanson i Mancini, 1996: 9)");
  });

  it("omits the page when citing the work as a whole", () => {
    expect(formatInText(book([person("Becker", "Howard")], 2007), style)).toBe("(Becker, 2007)");
  });

  it("formats the article numbering volume/issue: pages with an en dash (Lekta kucni-stil)", () => {
    const source: Source = {
      type: "article",
      authors: [person("Đurđević", "Željka")],
      year: 2013,
      yearSuffix: "b",
      title: "Čitanje izbornih programa: Šibenik i Čakovec",
      journal: "Politička misao",
      volume: "17",
      issue: "6",
      pages: "792-805",
    };
    expect(formatBibliographyEntry(source, style)).toBe(
      "Đurđević, Željka (2013b) Čitanje izbornih programa: Šibenik i Čakovec. Politička misao 17/6: 792–805.",
    );
    expect(formatInText(source, style, "800")).toBe("(Đurđević, 2013b: 800)");
  });
});

describe("other source types", () => {
  it("formats a chapter in an edited book", () => {
    const source: Source = {
      type: "chapter",
      authors: [person("Kovačić", "Ljiljana")],
      year: 2018,
      title: "Žene u hrvatskom saboru",
      editors: [person("Njegovan", "Ćiril"), person("Džaja", "Šime")],
      bookTitle: "Političke stranke i izbori",
      place: "Zagreb",
      publisher: "Fakultet političkih znanosti",
      pages: "21–48",
    };
    expect(formatBibliographyEntry(source, style)).toBe(
      "Kovačić, Ljiljana (2018) Žene u hrvatskom saboru. U: Ćiril Njegovan i Šime Džaja (ur.) Političke stranke i izbori. Zagreb: Fakultet političkih znanosti: 21–48.",
    );
  });

  it("formats a web source with a mandatory access date", () => {
    const source: Source = {
      type: "web",
      authors: [{ kind: "organization", acronym: "DZS", name: "Državni zavod za statistiku" }],
      year: 2022,
      title: "Popis stanovništva 2021.",
      url: "https://podaci.dzs.hr/",
      accessed: "2026-10-03",
    };
    expect(formatBibliographyEntry(source, style)).toBe(
      "DZS (Državni zavod za statistiku) (2022) Popis stanovništva 2021. https://podaci.dzs.hr/ (pristupljeno 3. 10. 2026.)",
    );
    expect(formatInText(source, style)).toBe("(DZS, 2022)");
  });

  it("rejects an invalid access date", () => {
    const source: Source = {
      type: "web",
      authors: [person("Horvat", "Ana")],
      year: 2024,
      title: "Blog",
      url: "https://example.org",
      accessed: "2026-02-30",
    };
    expect(() => formatBibliographyEntry(source, style)).toThrow(CitationInputError);
  });

  it("does not double the period after a title ending in a question mark", () => {
    const source = book([person("Šimić", "Đuro")], 2020, "Što je politika?");
    expect(formatBibliographyEntry(source, style)).toBe(
      "Šimić, Đuro (2020) Što je politika? Zagreb: Nakladnik.",
    );
  });
});

describe("authors", () => {
  it("uses „i sur.“ for three or more authors in text", () => {
    const source = book(
      [person("Čulo", "Ivan"), person("Ćorić", "Mia"), person("Žitko", "Luka")],
      2021,
    );
    expect(formatInText(source, style, "3–4")).toBe("(Čulo i sur., 2021: 3–4)");
  });

  it("lists all authors with full names in the bibliography", () => {
    const source = book(
      [person("Čulo", "Ivan"), person("Ćorić", "Mia"), person("Žitko", "Luka")],
      2021,
    );
    expect(formatBibliographyEntry(source, style)).toBe(
      "Čulo, Ivan, Ćorić, Mia i Žitko, Luka (2021) Naslov. Zagreb: Nakladnik.",
    );
  });

  it("rejects a source without authors or with an empty family name", () => {
    expect(() => formatInText(book([], 2020), style)).toThrow(CitationInputError);
    expect(() => formatInText(book([person(" ", "Ana")], 2020), style)).toThrow(CitationInputError);
  });
});

describe("ordering", () => {
  it("sorts by Croatian alphabet, then chronologically", () => {
    const sources = [
      book([person("Šiber", "Ivan")], 2003),
      book([person("Čulo", "Ivan")], 2021),
      book([person("Cvitan", "Ana")], 2019),
      book([person("Ćorić", "Mia")], 2010),
      book([person("Cvitan", "Ana")], 2001),
      book([person("Sabol", "Zoran")], 2005),
      book([person("Zubak", "Iva")], 2000),
    ];
    expect(
      sortBibliography(sources).map((s) => {
        const first = s.authors[0]!;
        return `${first.kind === "person" ? first.family : ""} ${s.year}`;
      }),
    ).toEqual([
      "Cvitan 2001",
      "Cvitan 2019",
      "Čulo 2021",
      "Ćorić 2010",
      "Sabol 2005",
      "Šiber 2003",
      "Zubak 2000",
    ]);
  });

  it("assigns a and b to same-author same-year works by title", () => {
    const first = book([person("Lapavitsas", "Costas")], 2013, "Zadnji naslov");
    const second = book([person("Lapavitsas", "Costas")], 2013, "Analiza");
    const other = book([person("Lapavitsas", "Costas")], 2011);
    const result = assignYearSuffixes([first, second, other]);
    expect(result.map((s) => s.yearSuffix)).toEqual(["b", "a", undefined]);
    expect(first.yearSuffix).toBeUndefined();
  });

  it("keeps existing suffixes and never reuses them", () => {
    const tagged = { ...book([person("Lapavitsas", "Costas")], 2013, "Analiza"), yearSuffix: "a" };
    const untaggedB = book([person("Lapavitsas", "Costas")], 2013, "Beta");
    const untaggedC = book([person("Lapavitsas", "Costas")], 2013, "Cijena");
    expect(assignYearSuffixes([tagged, untaggedB, untaggedC]).map((s) => s.yearSuffix)).toEqual([
      "a",
      "b",
      "c",
    ]);
    expect(assignYearSuffixes([tagged, untaggedC]).map((s) => s.yearSuffix)).toEqual(["a", "b"]);
  });
});

describe("style config", () => {
  it("records its Lekta provenance (D-83)", () => {
    expect(fpzgConfig.provenance.decision).toMatch(/^D-83/);
    expect(fpzgConfig.provenance.lektaCommit).toMatch(/^[0-9a-f]{7,40}$/);
  });

  it("fails closed on a malformed config", () => {
    expect(() =>
      parseCitationStyle({ ...fpzgConfig, inText: { ...fpzgConfig.inText, open: 1 } }),
    ).toThrow(CitationStyleError);
    expect(() => parseCitationStyle({ ...fpzgConfig, style: "numeric" })).toThrow(
      CitationStyleError,
    );
    expect(() => parseCitationStyle({ ...fpzgConfig, rangeDash: "" })).toThrow(CitationStyleError);
    expect(() => parseCitationStyle(null)).toThrow(CitationStyleError);
  });
});

describe("a page typed with its own word", () => {
  it.each([
    ["str. 12", "12"],
    ["Str.12-13", "12–13"],
    ["str 12", "12"],
    ["stranica 12", "12"],
    ["stranice 12 – 13", "12–13"],
    ["s. 12", "12"],
    ["p. 12", "12"],
    ["pp. 12-13", "12–13"],
    ["str. 12 - str. 15", "12–15"],
    ["str. 3, str. 9", "3, 9"],
    ["str. xii", "xii"],
    ["strana 12", "12"],
    ["str.: 12", "12"],
    ["str. 12.", "12."],
    ["str. 12 i str. 15", "12 i 15"],
    ["str. 12 i dalje", "12 i dalje"],
    ["str. S12-S20", "S12–S20"],
  ])("the word is the style's own: %s", (typed, shown) => {
    expect(normalizePages(typed, style)).toBe(shown);
  });

  // "S12" is a page of a supplement; beside something that is not a page the word stays.
  it.each([
    "12",
    "S12",
    "p12",
    "xii",
    "pogl. 3",
    "stupac 4",
    "str. nepoznato",
    "s. v. rad",
    "s. v rad",
    "t. 12",
    "pogl. 3, str. 12",
    "str. 12, bilj. 3",
    "sv. 2, str. 12, str. 14",
  ])("stays as typed: %s", (typed) => {
    expect(normalizePages(typed, style)).toBe(typed);
  });

  it("keeps the word after a dash that does not join two pages", () => {
    expect(normalizePages("bilj. 3 - str. 12", style)).toBe("bilj. 3–str. 12");
  });

  it("reads a long text in one pass", () => {
    const long = `str.${" ".repeat(5_000)}12, ${"str. 1, ".repeat(1_000)}kraj`;
    const start = performance.now();
    expect(normalizePages(long, style)).toBe(long);
    expect(performance.now() - start).toBeLessThan(1_000);
  });

  // CodeQL: a long run of white space, wherever it stands, is read once.
  it.each([
    ["after a page", (run: string) => `1${run}y`],
    ["after a page word", (run: string) => `str.${run}y`],
    ["after a comma", (run: string) => `1,${run}y`],
    ["before a dash", (run: string) => `y${run}y-1`],
  ])("reads 50 000 tabs %s at once", (_, of) => {
    const typed = of("\t".repeat(50_000));
    const start = performance.now();
    const shown = normalizePages(typed, style);
    expect(performance.now() - start).toBeLessThan(500);
    expect(shown).toBe(typed.replace("-", "–"));
  });

  it("reads any white space as one space beside a page word, and leaves other text as typed", () => {
    expect(normalizePages("str.\t\u00a012,  str. 14", style)).toBe("12, 14");
    expect(normalizePages("12,  14", style)).toBe("12,  14");
    expect(normalizePages("12 - - 14", style)).toBe("12––14");
  });

  it("prints no word where the style has none", () => {
    const source = book([person("Horvat", "Ana")], 2010);
    expect(formatInText(source, style, "str. 12")).toBe("(Horvat, 2010: 12)");
  });
});

// TEH-18: a standard is cited by its designation, with the point of it.
describe("a standard in the text", () => {
  const standard = { type: "standard", title: "Ogledna norma" } as const;
  const shown = (source: Parameters<typeof formatCitationInText>[0]) =>
    formatCitationInText(source, style, "4.2", "nepotpun", { locatorWord: "t." });

  it("is named by its designation, and by its title when none is recorded", () => {
    expect(shown({ ...standard, standardNumber: "HRN EN 1234:2020" })).toBe(
      "(HRN EN 1234:2020: t. 4.2)",
    );
    expect(shown(standard)).toBe("(Ogledna norma: t. 4.2)");
  });
});
