import { describe, expect, it } from "vitest";

import {
  CitationInputError,
  formatIeeeBibliographyEntry,
  formatNumberedBibliographyEntry,
  parseCitationStyle,
  PRINTED_STYLES,
  type Source,
} from "./index.ts";

// Synthetic data only: invented authors, titles and publishers.
const ieee = PRINTED_STYLES.ieee;
const person = (family: string, given: string) => ({ kind: "person", family, given }) as const;
const ana = person("Horvat", "Ana");

const book: Source = {
  type: "book",
  authors: [ana],
  year: 2020,
  title: "Primjer knjige",
  place: "Zagreb",
  publisher: "Ogledna naklada",
};
const article: Source = {
  type: "article",
  authors: [ana, person("Kovač", "Ivan Marko")],
  year: 2019,
  title: "Primjer članka",
  journal: "Ogledni časopis",
  volume: "7",
  issue: "2",
  pages: "10-24",
};
const chapter: Source = {
  type: "chapter",
  authors: [ana],
  year: 2021,
  title: "Primjer poglavlja",
  bookTitle: "Primjer zbornika",
  editors: [person("Babić", "Marta")],
  place: "Split",
  publisher: "Ogledna naklada",
  pages: "31-45",
};
const web: Source = {
  type: "web",
  authors: [{ kind: "organization", name: "Ogledni institut" }],
  year: 2022,
  title: "Primjer mrežnog izvora",
  url: "https://primjer.example/izvor",
  accessed: "2026-12-05",
};

describe("IEEE list line", () => {
  it("book: initials first, year at the end", () => {
    expect(formatIeeeBibliographyEntry(book, ieee)).toBe(
      "A. Horvat, Primjer knjige. Zagreb: Ogledna naklada, 2020.",
    );
  });

  it("article: quoted title, vol., no., pp. with an en dash, year last", () => {
    expect(formatIeeeBibliographyEntry(article, ieee)).toBe(
      'A. Horvat and I. M. Kovač, "Primjer članka," Ogledni časopis, vol. 7, no. 2, pp. 10–24, 2019.',
    );
  });

  it("article: volume, issue and pages are optional; a single page is p.", () => {
    expect(
      formatIeeeBibliographyEntry(
        {
          type: "article",
          authors: article.authors,
          year: 2019,
          title: article.title,
          journal: "Ogledni časopis",
        },
        ieee,
      ),
    ).toBe('A. Horvat and I. M. Kovač, "Primjer članka," Ogledni časopis, 2019.');
    expect(formatIeeeBibliographyEntry({ ...article, pages: "5" } as Source, ieee)).toContain(
      ", p. 5, 2019.",
    );
  });

  it("chapter: in book title, editors with Ed., place, publisher, year, pp.", () => {
    expect(formatIeeeBibliographyEntry(chapter, ieee)).toBe(
      'A. Horvat, "Primjer poglavlja," in Primjer zbornika, M. Babić, Ed. Split: Ogledna naklada, 2021, pp. 31–45.',
    );
    const two = {
      ...chapter,
      editors: [person("Babić", "Marta"), person("Jurić", "Petar")],
    } as Source;
    expect(formatIeeeBibliographyEntry(two, ieee)).toContain("M. Babić and P. Jurić, Eds. Split");
  });

  it("web: [Online]. Available and Accessed with the English month abbreviation", () => {
    expect(formatIeeeBibliographyEntry(web, ieee)).toBe(
      'Ogledni institut, "Primjer mrežnog izvora," 2022. [Online]. Available: https://primjer.example/izvor. Accessed: Dec. 5, 2026.',
    );
  });

  it("joins three authors with a serial comma and shortens seven to the first plus et al.", () => {
    const three = {
      ...book,
      authors: [ana, person("Kovač", "Ivan"), person("Šimić", "Željko")],
    } as Source;
    expect(formatIeeeBibliographyEntry(three, ieee)).toMatch(
      /^A\. Horvat, I\. Kovač, and Ž\. Šimić, /,
    );
    const six = {
      ...book,
      authors: Array.from({ length: 6 }, (_, i) => person(`Autor${i}`, "Ana")),
    } as Source;
    expect(formatIeeeBibliographyEntry(six, ieee)).toContain("A. Autor4, and A. Autor5, Primjer");
    const seven = {
      ...book,
      authors: Array.from({ length: 7 }, (_, i) => person(`Autor${i}`, "Ana")),
    } as Source;
    expect(formatIeeeBibliographyEntry(seven, ieee)).toMatch(/^A\. Autor0 et al\., Primjer/);
  });

  it("makes hyphenated and compound given names into initials", () => {
    const s = { ...book, authors: [person("Marić", "Jean-Pierre")] } as Source;
    expect(formatIeeeBibliographyEntry(s, ieee)).toMatch(/^J\.-P\. Marić, /);
  });

  it("fails closed instead of printing a partial line", () => {
    expect(() => formatIeeeBibliographyEntry({ ...book, authors: [] } as Source, ieee)).toThrow(
      CitationInputError,
    );
    expect(() => formatIeeeBibliographyEntry({ ...book, publisher: " " } as Source, ieee)).toThrow(
      CitationInputError,
    );
    expect(() =>
      formatIeeeBibliographyEntry({ ...book, authors: [person("Horvat", " ")] } as Source, ieee),
    ).toThrow(CitationInputError);
    expect(() =>
      formatIeeeBibliographyEntry({ ...web, accessed: "2026-02-31" } as Source, ieee),
    ).toThrow(CitationInputError);
    expect(() => formatIeeeBibliographyEntry({ ...chapter, editors: [] } as Source, ieee)).toThrow(
      CitationInputError,
    );
    expect(() => formatIeeeBibliographyEntry({ ...book, year: 99 } as Source, ieee)).toThrow(
      CitationInputError,
    );
  });
});

describe("numbered line is IEEE only for the ieee style", () => {
  it("prefixes the IEEE line with [n]", () => {
    expect(formatNumberedBibliographyEntry(3, book, ieee)).toBe(
      "[3] A. Horvat, Primjer knjige. Zagreb: Ogledna naklada, 2020.",
    );
  });

  it("keeps the Vancouver line and a numeric FPZG-based style byte-identical to the shared formatter", () => {
    const vancouver = PRINTED_STYLES.vancouver;
    expect(formatNumberedBibliographyEntry(1, book, vancouver)).toBe(
      "1. Horvat, Ana (2020) Primjer knjige. Zagreb: Ogledna naklada.",
    );
    const numericFpzg = parseCitationStyle({
      ...PRINTED_STYLES.fpzg,
      style: "numeric",
      numeric: {
        open: "[",
        close: "]",
        listMarker: "bracket",
        pageLabel: "str. ",
        pageSeparator: ", ",
      },
    });
    expect(formatNumberedBibliographyEntry(2, article, numericFpzg)).toBe(
      "[2] Horvat, Ana i Kovač, Ivan Marko (2019) Primjer članka. Ogledni časopis 7/2: 10–24.",
    );
  });

  it("rejects the ieee line for a non-numeric style", () => {
    const { numeric: ignored, ...plain } = ieee;
    expect(() => formatNumberedBibliographyEntry(1, book, plain)).toThrow(CitationInputError);
  });
});
