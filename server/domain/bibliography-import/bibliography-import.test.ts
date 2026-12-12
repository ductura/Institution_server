import { describe, expect, it } from "vitest";

import {
  NO_PLACE,
  createDuplicateIndex,
  findDuplicate,
  judgeCandidate,
  normalizeDoi,
  MAX_IMPORT_TEXT_LENGTH,
  normalizeIsbn,
  parseBibliography,
  planImport,
  serializeBibliography,
  withId,
  type ExportableSource,
  type ImportFormat,
  type ParsedFile,
} from "./index.ts";
import { MAX_DOCUMENT_SOURCES, validateSources } from "../document/index.ts";

const TODAY = "2026-12-11";

const BIBTEX = `
@comment{izmišljena datoteka}
@article{kovac2019,
  author = {Kova{\\v c}, Ana and Novak, Ivo},
  title = {Izmišljeni {\\"o}lak: kompost i vrt},
  journal = {Časopis za izmišljeno},
  year = {2019},
  volume = {12},
  number = {3},
  pages = {10--20},
  doi = {10.9999/IZMISLJENO.42}
}
@book{horvat2020,
  author = {Horvat, Marta},
  title = "Izmišljena knjiga",
  publisher = {Izmišljena naklada},
  address = {Izmišljeni grad},
  year = 2020,
  isbn = {978-0-306-40615-7}
}
@incollection{babic2018,
  author = {Babić, Luka},
  editor = {Perić, Jana and Marić, Ante},
  title = {Poglavlje o ničemu},
  booktitle = {Zbornik izmišljenih radova},
  publisher = {Zbornik d.o.o.},
  year = {2018},
  pages = {5--9}
}
@misc{udruga,
  author = {{Izmišljena udruga}},
  title = {Mrežna stranica o kompostu},
  url = {https://izvor.example.invalid/kompost},
  urldate = {2026-11-02},
  year = {2024}
}
@inproceedings{bezurednika,
  author = {Tomić, Ena},
  title = {Rad bez urednika},
  booktitle = {Zbornik},
  year = {2017}
}
@article{bezautora,
  title = {Bez autora},
  journal = {J},
  year = {2001}
}
`;

const RIS = `TY  - JOUR
AU  - Kovač, Ana
AU  - Novak, Ivo
TI  - Izmišljeni olak: kompost i vrt
JO  - Časopis za izmišljeno
PY  - 2019///
VL  - 12
IS  - 3
SP  - 10
EP  - 20
DO  - 10.9999/izmisljeno.42
ER  - 

TY  - BOOK
AU  - Horvat, Marta
TI  - Izmišljena knjiga
PB  - Izmišljena naklada
CY  - Izmišljeni grad
PY  - 2020
SN  - 9780306406157
ER  - 

TY  - ELEC
AU  - Izmišljena Udruga
TI  - Mrežna stranica o kompostu
UR  - https://izvor.example.invalid/kompost
Y2  - 2026/11/02
PY  - 2024
ER  - 

TY  - GEN
AU  - Nitko, Nitko
TI  - Nepodržana vrsta
ER  - 
`;

// CSL JSON writes DOI, ISBN and URL in capitals; the lint wants camelCase keys, so they are renamed in the text.
const capitals = (text: string): string =>
  text.replace(/"(doi|isbn|url)":/gu, (_m, key: string) => `"${key.toUpperCase()}":`);
const CSL = capitals(
  JSON.stringify([
    {
      type: "article-journal",
      title: "Izmišljeni olak: kompost i vrt",
      author: [
        { family: "Kovač", given: "Ana" },
        { family: "Novak", given: "Ivo" },
      ],
      issued: { "date-parts": [[2019]] },
      "container-title": "Časopis za izmišljeno",
      volume: "12",
      issue: "3",
      page: "10-20",
      doi: "10.9999/IZMISLJENO.42",
    },
    {
      type: "book",
      title: "Izmišljena knjiga",
      author: [{ family: "Horvat", given: "Marta" }],
      issued: { "date-parts": [[2020]] },
      publisher: "Izmišljena naklada",
      "publisher-place": "Izmišljeni grad",
      isbn: "9780306406157",
    },
    {
      type: "webpage",
      title: "Mrežna stranica o kompostu",
      author: [{ literal: "Izmišljena udruga" }],
      url: "https://izvor.example.invalid/kompost",
      accessed: { "date-parts": [[2026, 11, 2]] },
      issued: { "date-parts": [[2024]] },
    },
    { type: "book", title: "Bez autora" },
    "nije objekt",
  ]),
);

function ok(parsed: ParsedFile) {
  if (!parsed.ok) throw new Error(`not ok: ${parsed.reason}`);
  return parsed;
}

describe("reading a file", () => {
  it("reads BibTeX: types, LaTeX, DOI in lowercase, ISBN as digits, braced organization", () => {
    const parsed = ok(parseBibliography("bibtex", BIBTEX, TODAY));
    expect(parsed.entries.map((e) => e.index)).toEqual([0, 1, 2, 3]);
    const [article, book, chapter, web] = parsed.entries.map((e) => e.entry);
    expect(article?.draft).toMatchObject({
      type: "article",
      title: "Izmišljeni ölak: kompost i vrt",
      journal: "Časopis za izmišljeno",
      year: 2019,
      volume: "12",
      issue: "3",
      pages: "10-20",
      authors: [
        { kind: "person", family: "Kovač", given: "Ana" },
        { kind: "person", family: "Novak", given: "Ivo" },
      ],
    });
    expect(article).toMatchObject({ doi: "10.9999/izmisljeno.42", isbn: null, undated: false });
    expect(book).toMatchObject({ isbn: "9780306406157" });
    expect(book?.draft).toMatchObject({ type: "book", place: "Izmišljeni grad", year: 2020 });
    expect(chapter?.draft).toMatchObject({
      type: "chapter",
      bookTitle: "Zbornik izmišljenih radova",
      place: NO_PLACE,
      editors: [
        { kind: "person", family: "Perić", given: "Jana" },
        { kind: "person", family: "Marić", given: "Ante" },
      ],
    });
    expect(web?.draft).toMatchObject({
      type: "web",
      authors: [{ kind: "organization", name: "Izmišljena udruga" }],
      accessed: "2026-11-02",
    });
    expect(parsed.rejected).toEqual([
      { index: 4, reason: "missing_field", field: "editors" },
      { index: 5, reason: "missing_author" },
    ]);
  });

  it("reads RIS: continuation, page range, ISBN from SN, access date, unsupported type", () => {
    const parsed = ok(parseBibliography("ris", RIS, TODAY));
    expect(parsed.entries).toHaveLength(3);
    expect(parsed.entries[0]?.entry.draft).toMatchObject({ type: "article", pages: "10-20" });
    expect(parsed.entries[0]?.entry.doi).toBe("10.9999/izmisljeno.42");
    expect(parsed.entries[1]?.entry.isbn).toBe("9780306406157");
    expect(parsed.entries[2]?.entry.draft).toMatchObject({ type: "web", accessed: "2026-11-02" });
    expect(parsed.rejected).toEqual([{ index: 3, reason: "unsupported_type" }]);
  });

  it("reads CSL JSON: a list, a literal organization, a non-object entry", () => {
    const parsed = ok(parseBibliography("csl-json", CSL, TODAY));
    expect(parsed.entries.map((e) => e.index)).toEqual([0, 1, 2]);
    expect(parsed.entries[2]?.entry.draft).toMatchObject({
      authors: [{ kind: "organization", name: "Izmišljena udruga" }],
      accessed: "2026-11-02",
    });
    expect(parsed.rejected).toEqual([
      { index: 3, reason: "missing_author" },
      { index: 4, reason: "invalid_record" },
    ]);
  });

  it("gives the same records from the same data in all three formats", () => {
    const strip = (parsed: ParsedFile) =>
      ok(parsed)
        .entries.slice(0, 2)
        .map((e) => ({ ...e.entry }));
    const a = strip(parseBibliography("bibtex", BIBTEX, TODAY));
    const b = strip(parseBibliography("ris", RIS, TODAY));
    const c = strip(parseBibliography("csl-json", CSL, TODAY));
    // The article title in the BibTeX file has an extra diaeresis; compare the rest.
    for (const [x, y] of [
      [a, b],
      [b, c],
    ] as const) {
      expect(x[1]).toEqual(y[1]);
      expect({ ...x[0], draft: { ...x[0]!.draft, title: "" } }).toEqual({
        ...y[0],
        draft: { ...y[0]!.draft, title: "" },
      });
    }
  });

  it("marks a source with no year as undated and uses the date given for the year", () => {
    const parsed = ok(
      parseBibliography(
        "bibtex",
        "@book{x, author={Ime, Autor}, title={Bez godine}, publisher={P}, address={G}}",
        TODAY,
      ),
    );
    expect(parsed.entries[0]?.entry).toMatchObject({ undated: true, draft: { year: 2026 } });
  });

  it("skips metadata by its own delimiter, so a stray parenthesis or brace does not eat the next entry", () => {
    const file =
      "@comment{Export (draft}\n@comment{escaped \\} and (}\n" +
      "@book{a1, author = {Horvat, Marta}, title = {Izmišljena knjiga}, year = {2020}, publisher = {Izmišljeni}}";
    const parsed = ok(parseBibliography("bibtex", file, TODAY));
    expect(parsed.rejected).toEqual([]);
    expect(parsed.entries).toHaveLength(1);
  });

  it("rejects an entry whose type names an object property and still imports the rest", () => {
    const good = { type: "book", title: "Valjana knjiga", author: [{ family: "Ime", given: "A" }] };
    for (const type of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      const csl = JSON.stringify([{ ...good, type, title: "Lažna vrsta" }, good]);
      const fromCsl = ok(parseBibliography("csl-json", csl, TODAY));
      expect(fromCsl.rejected).toEqual([{ index: 0, reason: "unsupported_type" }]);
      expect(fromCsl.entries.map((e) => e.entry.draft.title)).toEqual(["Valjana knjiga"]);
    }
    // BibTeX entry types are letters only and lowercased, so "constructor" is the one that reaches the table.
    for (const type of ["constructor", "Constructor"]) {
      const bib = `@${type}{a, title={Lažna vrsta}}\n@book{b, author={Ime, A}, title={Valjana knjiga}}`;
      const fromBib = ok(parseBibliography("bibtex", bib, TODAY));
      expect(fromBib.rejected).toEqual([{ index: 0, reason: "unsupported_type" }]);
      expect(fromBib.entries.map((e) => e.entry.draft.title)).toEqual(["Valjana knjiga"]);
    }
  });

  it("refuses a file that is not readable, empty or too long, without throwing", () => {
    expect(parseBibliography("bibtex", "@book{x, title = {nezatvoreno", TODAY)).toEqual({
      ok: false,
      reason: "unreadable",
    });
    expect(parseBibliography("bibtex", "samo tekst", TODAY)).toEqual({
      ok: false,
      reason: "empty",
    });
    expect(parseBibliography("csl-json", "{", TODAY)).toEqual({ ok: false, reason: "unreadable" });
    expect(parseBibliography("csl-json", "[]", TODAY)).toEqual({ ok: false, reason: "empty" });
    expect(parseBibliography("csl-json", "42", TODAY)).toEqual({ ok: false, reason: "unreadable" });
    expect(parseBibliography("ris", "", TODAY)).toEqual({ ok: false, reason: "empty" });
    expect(parseBibliography("ris", "bez oznaka", TODAY)).toEqual({
      ok: false,
      reason: "unreadable",
    });
    const many = JSON.stringify(Array.from({ length: 501 }, () => ({})));
    expect(parseBibliography("csl-json", many, TODAY)).toEqual({
      ok: false,
      reason: "too_many_entries",
    });
  });

  it("rejects an entry whose field is too long or holds a forbidden code point, never truncates", () => {
    const long = "x".repeat(1001);
    const parsed = ok(
      parseBibliography(
        "ris",
        `TY  - BOOK\nAU  - A, B\nTI  - ${long}\nPB  - P\nCY  - G\nPY  - 2020\nER  - \n`,
        TODAY,
      ),
    );
    expect(parsed.entries).toHaveLength(0);
    expect(parsed.rejected).toEqual([{ index: 0, reason: "invalid_record" }]);
    const hidden = ok(
      parseBibliography("ris", `TY  - BOOK\nAU  - A, B\nTI  - Ti​tul\nER  - \n`, TODAY),
    );
    expect(hidden.entries[0]?.entry.draft.title).toBe("Titul");
  });

  it("does not repeat the text of an entry in a refusal", () => {
    const parsed = ok(
      parseBibliography("csl-json", '[{"type":"book","title":"Tajni naslov"}]', TODAY),
    );
    expect(JSON.stringify(parsed.rejected)).not.toContain("Tajni");
  });

  it("every record it produces passes the document's own source validation", () => {
    for (const [format, text] of [
      ["bibtex", BIBTEX],
      ["ris", RIS],
      ["csl-json", CSL],
    ] as const) {
      for (const { entry } of ok(parseBibliography(format, text, TODAY)).entries) {
        const errors: { path: string; code: string }[] = [];
        validateSources(
          [withId(entry.draft, "00000000-0000-4000-8000-000000000001")],
          errors as never,
        );
        expect(errors, format).toEqual([]);
      }
    }
  });
});

describe("writing a file", () => {
  const SOURCES = [
    {
      record: {
        id: "00000000-0000-4000-8000-000000000001",
        type: "article",
        authors: [
          { kind: "person", family: "Kovač", given: "Ana" },
          { kind: "organization", name: "Izmišljena udruga & sin" },
        ],
        year: 2019,
        title: "Naslov s % i $ i # znakovima",
        journal: "Časopis za izmišljeno",
        volume: "12",
        issue: "3",
        pages: "10-20",
      },
      doi: "10.9999/izmisljeno.42",
      isbn: null,
      undated: false,
    },
    {
      record: {
        id: "00000000-0000-4000-8000-000000000002",
        type: "book",
        authors: [{ kind: "person", family: "Horvat", given: "Marta" }],
        year: 2026,
        title: "Knjiga bez godine",
        place: NO_PLACE,
        publisher: "Izmišljena naklada",
      },
      doi: null,
      isbn: "9780306406157",
      undated: true,
    },
    {
      record: {
        id: "00000000-0000-4000-8000-000000000003",
        type: "chapter",
        authors: [{ kind: "person", family: "Babić", given: "Luka" }],
        year: 2018,
        title: "Poglavlje",
        editors: [{ kind: "person", family: "Perić", given: "Jana" }],
        bookTitle: "Zbornik",
        place: "Izmišljeni grad",
        publisher: "Zbornik d.o.o.",
        pages: "5-9",
      },
      doi: null,
      isbn: null,
      undated: false,
    },
    {
      record: {
        id: "00000000-0000-4000-8000-000000000004",
        type: "web",
        authors: [{ kind: "organization", name: "Izmišljena udruga" }],
        year: 2024,
        title: "Mrežna stranica",
        url: "https://izvor.example.invalid/kompost",
        accessed: "2026-11-02",
      },
      doi: null,
      isbn: null,
      undated: false,
    },
  ] as unknown as ExportableSource[];

  it.each(["bibtex", "ris", "csl-json"] as ImportFormat[])(
    "%s: what is written is read back as the same records",
    (format) => {
      const file = serializeBibliography(format, SOURCES);
      const back = ok(parseBibliography(format, file, TODAY));
      expect(back.rejected).toEqual([]);
      expect(back.entries).toHaveLength(SOURCES.length);
      back.entries.forEach(({ entry }, i) => {
        const record: Record<string, unknown> = { ...SOURCES[i]!.record };
        delete record.id;
        expect(entry.draft).toEqual(record);
        expect(entry).toMatchObject({
          doi: SOURCES[i]!.doi,
          isbn: SOURCES[i]!.isbn,
          undated: SOURCES[i]!.undated,
        });
      });
    },
  );

  it("writes an empty list as a file that is empty or an empty JSON list", () => {
    expect(serializeBibliography("bibtex", [])).toBe("");
    expect(serializeBibliography("ris", [])).toBe("");
    expect(JSON.parse(serializeBibliography("csl-json", []))).toEqual([]);
  });

  it("gives every BibTeX entry its own key", () => {
    const twin = { ...SOURCES[0]!, record: { ...SOURCES[0]!.record, id: "x" } } as ExportableSource;
    const keys = [
      ...serializeBibliography("bibtex", [SOURCES[0]!, twin]).matchAll(/@\w+\{([^,]+),/gu),
    ];
    expect(new Set(keys.map((k) => k[1])).size).toBe(2);
  });
});

describe("duplicates", () => {
  const known = [
    { id: "a", doi: "10.9999/abc", title: "Izmišljeni naslov: dio 1" },
    { id: "b", doi: null, title: "Čudan Naslov" },
  ];

  it("finds the same DOI whatever its spelling", () => {
    expect(findDuplicate({ doi: "https://doi.org/10.9999/ABC", title: "Drugo" }, known)).toEqual({
      of: "a",
      by: "doi",
    });
  });

  it("finds the same title ignoring case, accents and punctuation", () => {
    expect(findDuplicate({ doi: null, title: "cudan naslov!" }, known)).toEqual({
      of: "b",
      by: "title",
    });
  });

  it("is not a duplicate when neither matches, and a title with no letters never matches", () => {
    expect(findDuplicate({ doi: "10.9999/druga", title: "Nešto treće" }, known)).toBeNull();
    expect(
      findDuplicate({ doi: null, title: "…" }, [{ id: "c", doi: null, title: "!!" }]),
    ).toBeNull();
  });
});

describe("identifiers", () => {
  it("accepts a valid ISBN-10 and ISBN-13 only", () => {
    expect(normalizeIsbn("0-306-40615-2")).toBe("0306406152");
    expect(normalizeIsbn("ISBN 978-0-306-40615-7")).toBe("9780306406157");
    expect(normalizeIsbn("978-0-306-40615-8")).toBeNull();
    expect(normalizeIsbn("1234-5678")).toBeNull();
    expect(normalizeIsbn(undefined)).toBeNull();
  });

  it("writes a DOI in its one spelling, or nothing", () => {
    expect(normalizeDoi("doi: 10.1234/ABC.d")).toBe("10.1234/abc.d");
    expect(normalizeDoi("nije doi")).toBeNull();
  });
});

describe("planning an import", () => {
  let n = 0;
  const newId = () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`;

  it("adds new entries, skips a repeat of the list and of an earlier entry, keeps file order", () => {
    const text = capitals(
      JSON.stringify([
        {
          type: "book",
          title: "Nova knjiga",
          author: [{ family: "A", given: "B" }],
          issued: { "date-parts": [[2020]] },
        },
        {
          type: "book",
          title: "NOVA knjiga!",
          author: [{ family: "C", given: "D" }],
          issued: { "date-parts": [[2021]] },
        },
        {
          type: "article-journal",
          title: "Stari rad",
          doi: "10.1/X",
          "container-title": "J",
          author: [{ family: "E", given: "F" }],
          issued: { "date-parts": [[2019]] },
        },
        { type: "book", title: "Bez autora" },
      ]),
    );
    const plan = planImport({
      format: "csl-json",
      text,
      today: TODAY,
      existing: [{ id: "old", doi: null, title: "stari rad" }],
      newId,
    });
    if (!plan.ok) throw new Error("not ok");
    expect(plan.added.map((a) => a.index)).toEqual([0]);
    expect(plan.duplicates).toEqual([
      { index: 1, of: plan.added[0]!.record.id, by: "title" },
      { index: 2, of: "old", by: "title" },
    ]);
    expect(plan.rejected).toEqual([{ index: 3, reason: "missing_author" }]);
  });

  it("rejects what does not fit in a work as list_full, and a file it cannot read as a whole", () => {
    const existing = Array.from({ length: 500 }, (_, i) => ({
      id: `s${i}`,
      doi: null,
      title: `Naslov ${i}`,
    }));
    const text = '[{"type":"book","title":"Još jedan","author":[{"family":"A","given":"B"}]}]';
    const plan = planImport({ format: "csl-json", text, today: TODAY, existing, newId });
    expect(plan).toMatchObject({
      ok: true,
      added: [],
      rejected: [{ index: 0, reason: "list_full" }],
    });
    expect(planImport({ format: "ris", text: "", today: TODAY, existing: [], newId })).toEqual({
      ok: false,
      reason: "empty",
    });
  });
});

describe("what review found", () => {
  it("keeps CSL name particles and suffix in the stored person", () => {
    const text = JSON.stringify([
      {
        type: "book",
        title: "Pisma",
        author: [
          { family: "Gogh", given: "Vincent", "non-dropping-particle": "van" },
          { family: "Beethoven", given: "Ludwig", "dropping-particle": "van", suffix: "Jr." },
        ],
      },
    ]);
    const [entry] = ok(parseBibliography("csl-json", text, TODAY)).entries;
    expect(JSON.stringify(entry)).toContain("van Gogh");
    expect(JSON.stringify(entry)).toContain("Ludwig van Jr.");
  });

  it("refuses more than 50 authors or 20 editors instead of cutting the list", () => {
    const authors = Array.from({ length: 51 }, (_, i) => ({ family: `Autor${i}`, given: "A" }));
    const text = JSON.stringify([{ type: "book", title: "Mnogo autora", author: authors }]);
    expect(ok(parseBibliography("csl-json", text, TODAY)).rejected).toEqual([
      { index: 0, reason: "invalid_record" },
    ]);
    const fifty = JSON.stringify([
      { type: "book", title: "Pedeset", author: authors.slice(0, 50) },
    ]);
    expect(ok(parseBibliography("csl-json", fifty, TODAY)).entries).toHaveLength(1);
    const editors = Array.from({ length: 21 }, (_, i) => ({ family: `Urednik${i}`, given: "U" }));
    const chapter = JSON.stringify([
      {
        type: "chapter",
        title: "P",
        author: authors.slice(0, 1),
        editor: editors,
        "container-title": "Z",
      },
    ]);
    expect(ok(parseBibliography("csl-json", chapter, TODAY)).rejected).toEqual([
      { index: 0, reason: "invalid_record" },
    ]);
  });

  it("writes a URL and a DOI with braces so the file reads back whole", () => {
    const source = {
      record: {
        id: "00000000-0000-4000-8000-000000000009",
        type: "web",
        authors: [{ kind: "organization", name: "Izmišljena udruga" }],
        year: 2024,
        title: "Stranica",
        url: "https://izvor.example.invalid/trazi?q={&r=a\\b}",
        accessed: "2026-11-02",
      },
      doi: "10.9999/a{b}",
      isbn: null,
      undated: false,
    } as unknown as ExportableSource;
    const back = ok(parseBibliography("bibtex", serializeBibliography("bibtex", [source]), TODAY));
    expect(back.rejected).toEqual([]);
    expect(back.entries[0]?.entry.draft).toMatchObject({
      url: "https://izvor.example.invalid/trazi?q={&r=a\\b}",
    });
    expect(back.entries[0]?.entry.doi).toBe("10.9999/a{b}");
  });

  it("reads a DOI that Zotero wrote with escapes", () => {
    const text =
      "@article{k, author={A, B}, title={T}, journal={J}, year={2020}, doi={10.1000/a\\_b}}";
    expect(ok(parseBibliography("bibtex", text, TODAY)).entries[0]?.entry.doi).toBe("10.1000/a_b");
  });

  it("reads a braced name as an organization only when one brace group holds all of it", () => {
    const text = String.raw`@book{k, author={{Udruga Izmi{\v s}ljena} and {Prvi} {Drugi} and {Treci, A}}, title={T}, year={2020}}`;
    expect(ok(parseBibliography("bibtex", text, TODAY)).entries[0]?.entry.draft.authors).toEqual([
      { kind: "organization", name: "Udruga Izmišljena" },
      { kind: "person", family: "Drugi", given: "Prvi" },
      // One brace group holds the whole name, a comma included (the writer writes an organization so).
      { kind: "organization", name: "Treci, A" },
    ]);
  });

  it("decodes LaTeX in BibTeX names only: RIS and CSL JSON names are plain text", () => {
    const csl = JSON.stringify([
      {
        type: "book",
        title: "T",
        author: [{ literal: "Group {ABC}" }, { family: "A~B", given: "C" }],
      },
    ]);
    expect(ok(parseBibliography("csl-json", csl, TODAY)).entries[0]?.entry.draft.authors).toEqual([
      { kind: "organization", name: "Group {ABC}" },
      { kind: "person", family: "A~B", given: "C" },
    ]);
    const ris = "TY  - BOOK\nAU  - A~B, C\nTI  - T\nER  - \n";
    expect(ok(parseBibliography("ris", ris, TODAY)).entries[0]?.entry.draft.authors).toEqual([
      { kind: "person", family: "A~B", given: "C" },
    ]);
  });
});

describe("a hostile file costs time in proportion to its size", () => {
  const spaces = " ".repeat(400_000);
  const within = (run: () => void) => {
    const began = Date.now();
    run();
    expect(Date.now() - began).toBeLessThan(2000);
  };

  it("long runs of white space in names, ISBNs and page ranges", () => {
    within(() => {
      parseBibliography(
        "bibtex",
        `@book{k, author={A, B${spaces}x}, title={T}, isbn={${spaces}x}, pages={1${spaces}-${spaces}2}}`,
        TODAY,
      );
      parseBibliography(
        "bibtex",
        `@book{k, author={${spaces}and${spaces}and x}, title={T}}`,
        TODAY,
      );
      normalizeIsbn(`${spaces}9780306406157${spaces}`);
    });
  });

  it("still splits authors on 'and' only between white space at the top level", () => {
    const text =
      "@book{k, author={Prvi, A AND Drugi, B and {Brand and Co} and Treci, C}, title={T}, year={2020}}";
    const parsed = ok(parseBibliography("bibtex", text, TODAY));
    expect(
      parsed.entries[0]?.entry.draft.authors.map((a) => (a.kind === "person" ? a.family : a.name)),
    ).toEqual(["Prvi", "Drugi", "Brand and Co", "Treci"]);
  });

  it("reads page ranges with spaces and dashes", () => {
    const text =
      "@article{k, author={A, B}, title={T}, journal={J}, year={2020}, pages={ 10 -- 20 }}";
    expect(ok(parseBibliography("bibtex", text, TODAY)).entries[0]?.entry.draft).toMatchObject({
      pages: "10-20",
    });
  });
});

describe("review of the second round", () => {
  it("a full list of long accented titles costs one key per source, not one per pair", () => {
    // Accented titles of ~1000 characters make each title key costly: a pairwise check took
    // seconds here, so this fails without the index.
    const long = (n: number) => `${n} ${"Čađava šuma žuri ćuk ".repeat(46)}`.slice(0, 990);
    const existing = Array.from({ length: MAX_DOCUMENT_SOURCES }, (_, n) => ({
      id: `p${n}`,
      doi: `10.9999/p${n}`,
      title: long(n + 1000),
    }));
    const file = Array.from(
      { length: 470 },
      (_, n) => `@book{k${n}, author={Horvat, Ana}, title={${long(n)}}, year={2020}}`,
    ).join("\n");
    let ids = 0;
    const newId = () => `n${ids++}`;
    const began = Date.now();
    const full = planImport({ format: "bibtex", text: file, today: TODAY, existing, newId });
    const empty = planImport({ format: "bibtex", text: file, today: TODAY, existing: [], newId });
    expect(Date.now() - began).toBeLessThan(2000);
    expect(full.ok && full.rejected.length).toBe(470);
    expect(empty.ok && empty.added.length).toBe(470);
  });

  it("the index keeps the first source of a key and learns the sources added to it", () => {
    const index = createDuplicateIndex([
      { id: "a", doi: "10.9999/x", title: "Isti naslov" },
      { id: "b", doi: "10.9999/X", title: "isti NASLOV" },
    ]);
    expect(index.find({ doi: "10.9999/x", title: "Drugo" })).toEqual({ of: "a", by: "doi" });
    expect(index.find({ doi: null, title: "Isti naslov" })).toEqual({ of: "a", by: "title" });
    expect(index.find({ doi: "10.9999/novi", title: "Novi" })).toBeNull();
    index.add({ id: "c", doi: "10.9999/novi", title: "Novi" });
    expect(index.find({ doi: "10.9999/NOVI", title: "x" })).toEqual({ of: "c", by: "doi" });
    expect(index.find({ doi: null, title: "novi!" })).toEqual({ of: "c", by: "title" });
  });

  it("many entries against a full list are checked in a fraction of a second", () => {
    const long = "x".repeat(900);
    const existing = Array.from({ length: 250 }, (_, i) => ({
      id: `s${i}`,
      doi: null,
      title: `${long} ${i}`,
    }));
    const text = JSON.stringify(
      Array.from({ length: 250 }, (_, i) => ({
        type: "book",
        title: `${long} nov ${i}`,
        author: [{ family: "A", given: "B" }],
      })),
    );
    const began = Date.now();
    const plan = planImport({
      format: "csl-json",
      text,
      today: TODAY,
      existing,
      newId: () => `00000000-0000-4000-8000-${String(++idCounter).padStart(12, "0")}`,
    });
    expect(Date.now() - began).toBeLessThan(1500);
    expect(plan).toMatchObject({ ok: true });
  });

  it("an organization whose name holds a comma stays one organization in BibTeX and CSL JSON", () => {
    const name = "Ministarstvo znanosti, obrazovanja i sporta";
    const source = {
      record: {
        id: "00000000-0000-4000-8000-00000000000a",
        type: "web",
        authors: [{ kind: "organization", name }],
        year: 2024,
        title: "Stranica",
        url: "https://izvor.example.invalid/x",
        accessed: "2026-11-02",
      },
      doi: null,
      isbn: null,
      undated: false,
    } as unknown as ExportableSource;
    for (const format of ["bibtex", "csl-json"] as const) {
      const back = ok(parseBibliography(format, serializeBibliography(format, [source]), TODAY));
      expect(back.entries[0]?.entry.draft.authors, format).toEqual([
        { kind: "organization", name },
      ]);
    }
  });

  it("RIS has no mark for an organization: a name with a comma is read as a person (format boundary)", () => {
    const ris = "TY  - BOOK\nAU  - Ministarstvo, znanosti\nTI  - T\nER  - \n";
    expect(ok(parseBibliography("ris", ris, TODAY)).entries[0]?.entry.draft.authors).toEqual([
      { kind: "person", family: "Ministarstvo", given: "znanosti" },
    ]);
  });
});
let idCounter = 0;

describe("review of the third round", () => {
  const person = (i: number) => ({ family: `Autor${i}`, given: "A" });
  const longName = "x".repeat(201);

  it("refuses an entry with a person it cannot keep, in all three formats, instead of dropping the person", () => {
    const csl = JSON.stringify([
      {
        type: "book",
        title: "Jedan predug",
        author: [person(1), { family: longName, given: "B" }],
      },
      {
        type: "chapter",
        title: "Urednik organizacija",
        author: [person(1)],
        "container-title": "Z",
        editor: [{ literal: "Udruga" }],
      },
    ]);
    expect(ok(parseBibliography("csl-json", csl, TODAY))).toMatchObject({
      entries: [],
      rejected: [
        { index: 0, reason: "invalid_record" },
        { index: 1, reason: "invalid_record" },
      ],
    });
    const bib = `@book{k, author={Ok, A and ${longName}, B}, title={T}, year={2020}}`;
    expect(ok(parseBibliography("bibtex", bib, TODAY)).rejected).toEqual([
      { index: 0, reason: "invalid_record" },
    ]);
    const ris = `TY  - BOOK\nAU  - Ok, A\nAU  - ${longName}, B\nTI  - T\nER  - \n`;
    expect(ok(parseBibliography("ris", ris, TODAY)).rejected).toEqual([
      { index: 0, reason: "invalid_record" },
    ]);
    // An empty name is nothing to keep: it is not a loss.
    const empty = "@book{k, author={Ok, A and and Dva, B}, title={T}, year={2020}}";
    expect(ok(parseBibliography("bibtex", empty, TODAY)).entries).toHaveLength(1);
  });

  it("keeps a literal tilde and a double hyphen through a BibTeX export", () => {
    const source = {
      record: {
        id: "00000000-0000-4000-8000-00000000000b",
        type: "book",
        authors: [{ kind: "person", family: "Autor", given: "A" }],
        year: 2020,
        title: "Priblizno x ~ y -- i dalje",
        place: "Grad",
        publisher: "Naklada ~ d.o.o.",
      },
      doi: null,
      isbn: null,
      undated: false,
    } as unknown as ExportableSource;
    for (const format of ["bibtex", "ris", "csl-json"] as const) {
      const back = ok(parseBibliography(format, serializeBibliography(format, [source]), TODAY));
      expect(back.entries[0]?.entry.draft, format).toMatchObject({
        title: "Priblizno x ~ y -- i dalje",
        publisher: "Naklada ~ d.o.o.",
      });
    }
  });

  it("escapes literal braces and backslashes in a BibTeX export instead of dropping them", () => {
    const text = "Skupovi {x} i {} te a\\b, \\textbackslash{} \\{ ostatak";
    const source = {
      record: {
        id: "00000000-0000-4000-8000-00000000000c",
        type: "book",
        authors: [{ kind: "person", family: "Autor {A}", given: "B" }],
        year: 2020,
        title: text,
        place: "Grad",
        publisher: "Naklada {d}",
      },
      doi: null,
      isbn: null,
      undated: false,
    } as unknown as ExportableSource;
    const bib = serializeBibliography("bibtex", [source]);
    // Braces are written as macros, so every field stays balanced for BibTeX and biber.
    expect(bib).toContain("\\textbraceleft{}x\\textbraceright{}");
    const first = ok(parseBibliography("bibtex", bib, TODAY));
    expect(first.entries[0]?.entry.draft).toMatchObject({ title: text, publisher: "Naklada {d}" });
    expect(first.entries[0]?.entry.draft).toMatchObject({
      authors: [{ family: "Autor {A}", given: "B" }],
    });
  });

  it("reads an ISBN written with spaces, and still picks one out of several numbers", () => {
    expect(normalizeIsbn("978 0 306 40615 7")).toBe("9780306406157");
    expect(normalizeIsbn("ISBN 0 306 40615 2")).toBe("0306406152");
    expect(normalizeIsbn("9780306406158 9780306406157")).toBe("9780306406157");
    expect(normalizeIsbn("0306406152; 9780306406157")).toBe("0306406152");
    const ris = "TY  - BOOK\nAU  - A, B\nTI  - T\nSN  - 978 0 306 40615 7\nER  - \n";
    expect(ok(parseBibliography("ris", ris, TODAY)).entries[0]?.entry.isbn).toBe("9780306406157");
  });
});

describe("review of the train (#1521)", () => {
  const person = { family: "Izmisljen", given: "A" };
  /** CSL JSON spells the field in capitals. */
  const urlKey = "URL";

  it("refuses an entry with an overlong field instead of saving it without that field", () => {
    const csl = JSON.stringify([
      { type: "book", title: "Knjiga", author: [person], publisher: "N".repeat(301) },
      { type: "book", title: "Knjiga", author: [person], "publisher-place": "M".repeat(201) },
      {
        type: "article-journal",
        title: "Clanak",
        author: [person],
        "container-title": "Casopis",
        volume: "1".repeat(51),
      },
      {
        type: "article-journal",
        title: "Clanak",
        author: [person],
        "container-title": "C".repeat(501),
      },
      { type: "book", title: "T".repeat(1001), author: [person] },
    ]);
    const parsed = ok(parseBibliography("csl-json", csl, TODAY));
    expect(parsed.entries).toEqual([]);
    expect(parsed.rejected).toEqual(
      [0, 1, 2, 3, 4].map((index) => ({ index, reason: "invalid_record" })),
    );
    const bib = `@article{k, author={Izmisljen, A}, title={T}, journal={J}, year={2020}, pages={${"1".repeat(51)}}}`;
    expect(ok(parseBibliography("bibtex", bib, TODAY)).rejected).toEqual([
      { index: 0, reason: "invalid_record" },
    ]);
    const ris = `TY  - JOUR\nAU  - Izmisljen, A\nTI  - T\nJO  - J\nIS  - ${"2".repeat(51)}\nER  - \n`;
    expect(ok(parseBibliography("ris", ris, TODAY)).rejected).toEqual([
      { index: 0, reason: "invalid_record" },
    ]);
  });

  it("keeps a field at its limit and ignores long fields a kind does not keep", () => {
    const csl = JSON.stringify([
      { type: "book", title: "Knjiga", author: [person], publisher: "N".repeat(300) },
      {
        type: "webpage",
        title: "Stranica",
        author: [person],
        [urlKey]: "https://primjer.invalid/a",
        publisher: "N".repeat(400),
      },
    ]);
    const parsed = ok(parseBibliography("csl-json", csl, TODAY));
    expect(parsed.rejected).toEqual([]);
    expect(parsed.entries).toHaveLength(2);
    expect(parsed.entries[0]?.entry.draft).toMatchObject({ publisher: "N".repeat(300) });
  });
});

describe("review of the train (#1526): an export fits the import limit", () => {
  const sources: ExportableSource[] = Array.from({ length: 500 }, (_, i) => ({
    record: withId(
      {
        type: "article" as const,
        authors: Array.from({ length: 10 }, (_, a) => ({
          kind: "person" as const,
          family: `Izmišljenoprezime${a}`,
          given: `Izmišljenoime${a}`,
        })),
        year: 2000 + (i % 25),
        title: `Izmišljeni naslov broj ${i}`,
        journal: "Časopis za izmišljeno",
      },
      `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    ),
    doi: null,
    isbn: null,
    undated: false,
  }));

  it.each(["bibtex", "ris", "csl-json"] as const)(
    "reads %s back although the file is longer than the old limit of 500 000",
    (format) => {
      const file = serializeBibliography(format, sources);
      if (format === "csl-json") expect(file.length).toBeGreaterThan(500_000);
      expect(file.length).toBeLessThanOrEqual(MAX_IMPORT_TEXT_LENGTH);
      const back = parseBibliography(format, file, TODAY);
      expect(back.ok && back.entries).toHaveLength(500);
    },
  );
});

describe("a brace in an exported name or field", () => {
  const sourceOf = (authors: unknown[], title: string, publisher = "Naklada") =>
    ({
      record: {
        id: "00000000-0000-4000-8000-0000000000bb",
        type: "book",
        authors,
        year: 2020,
        title,
        place: "Grad",
        publisher,
      },
      doi: null,
      isbn: null,
      undated: false,
    }) as unknown as ExportableSource;

  // The braces of every field value stand in pairs, so BibTeX and biber can read the file.
  const balanced = (file: string): boolean =>
    file
      .split("\n")
      .filter((line) => /^\s+\w+ = /u.test(line))
      .every((line) => {
        let depth = 0;
        for (let i = 0; i < line.length; i += 1) {
          if (line[i] === "\\") i += 1;
          else if (line[i] === "{") depth += 1;
          else if (line[i] === "}") depth -= 1;
          if (depth < 0) return false;
        }
        return depth === 0;
      });

  it("an unmatched brace in a person's name keeps two authors two authors", () => {
    const source = sourceOf(
      [
        { kind: "person", family: "Prvi {", given: "A" },
        { kind: "person", family: "Drugi", given: "B" },
      ],
      "Naslov",
    );
    const file = serializeBibliography("bibtex", [source]);
    expect(balanced(file)).toBe(true);
    expect(ok(parseBibliography("bibtex", file, TODAY)).entries[0]?.entry.draft.authors).toEqual([
      { kind: "person", family: "Prvi {", given: "A" },
      { kind: "person", family: "Drugi", given: "B" },
    ]);
  });

  it("an unmatched brace in an organization stays an organization", () => {
    const source = sourceOf([{ kind: "organization", name: "Udruga }" }], "Naslov");
    const file = serializeBibliography("bibtex", [source]);
    expect(balanced(file)).toBe(true);
    expect(ok(parseBibliography("bibtex", file, TODAY)).entries[0]?.entry.draft.authors).toEqual([
      { kind: "organization", name: "Udruga }" },
    ]);
  });

  it("braces and backslashes in a title and a publisher are written in pairs and read back", () => {
    const source = sourceOf(
      [{ kind: "person", family: "A", given: "B" }],
      "Jedna { zagrada, par {x} i \\ crta",
      "Nakl}ada \\{",
    );
    const file = serializeBibliography("bibtex", [source]);
    expect(balanced(file)).toBe(true);
    expect(ok(parseBibliography("bibtex", file, TODAY)).entries[0]?.entry.draft).toMatchObject({
      title: "Jedna { zagrada, par {x} i \\ crta",
      publisher: "Nakl}ada \\{",
    });
  });

  it("reads the escaped braces that Zotero writes as before", () => {
    const text = String.raw`@book{k, author={Prvi \{, A and Drugi, B}, title={Naslov \{x\}}, publisher={P}, address={G}, year={2020}}`;
    const draft = ok(parseBibliography("bibtex", text, TODAY)).entries[0]?.entry.draft;
    expect(draft?.authors).toEqual([
      { kind: "person", family: "Prvi {", given: "A" },
      { kind: "person", family: "Drugi", given: "B" },
    ]);
    expect(draft?.title).toBe("Naslov {x}");
  });
});

describe("review of the train (#1545): a person's name parts survive a BibTeX round trip", () => {
  const people = [
    { kind: "person", family: "Kovač, ml.", given: "Ana" },
    { kind: "person", family: "Novak", given: "Ivo, st." },
    { kind: "person", family: "Horvat and Babić", given: "Marta" },
    { kind: "person", family: "van der Izmišljen", given: "Jan and Ivo" },
    { kind: "person", family: "Perić {x}", given: "Luka \\ } and" },
    { kind: "person", family: "Others", given: "Others" },
  ] as const;
  const chapter = {
    record: {
      id: "00000000-0000-4000-8000-0000000000cc",
      type: "chapter",
      authors: [...people, { kind: "organization", name: "Udruga, and Drugi" }],
      year: 2018,
      title: "Poglavlje",
      editors: people,
      bookTitle: "Zbornik",
      place: "Grad",
      publisher: "Naklada",
    },
    doi: null,
    isbn: null,
    undated: false,
  } as unknown as ExportableSource;

  it("exports and imports the same authors and chapter editors in BibTeX and CSL JSON", () => {
    // Every name here is one the record accepts.
    const errors: { path: string; code: string }[] = [];
    validateSources([chapter.record], errors as never);
    expect(errors).toEqual([]);
    for (const format of ["bibtex", "csl-json"] as const) {
      const back = ok(parseBibliography(format, serializeBibliography(format, [chapter]), TODAY));
      expect(back.rejected, format).toEqual([]);
      expect(back.entries[0]?.entry.draft, format).toMatchObject({
        authors: chapter.record.authors,
        editors: people,
      });
    }
  });

  it("writes each part of a person in its own braces", () => {
    const file = serializeBibliography("bibtex", [chapter]);
    expect(file).toContain("author = {{Kovač, ml.}, {Ana} and {Novak}, {Ivo, st.} and ");
  });

  it("reads commas and words inside braces as part of one name part", () => {
    const text = String.raw`@book{k, author={{Kova{\v c}, ml.}, Ana and Izmišljen, Jr., Ivo and Ana {Van Izmišljen} and Ana \v {C} and Prvi, A and others}, title={T}, year={2020}}`;
    expect(ok(parseBibliography("bibtex", text, TODAY)).entries[0]?.entry.draft.authors).toEqual([
      { kind: "person", family: "Kovač, ml.", given: "Ana" },
      // "von Last, Jr, First": the record has no suffix, so it stays with the family name.
      { kind: "person", family: "Izmišljen, Jr.", given: "Ivo" },
      { kind: "person", family: "Van Izmišljen", given: "Ana" },
      { kind: "person", family: "Č", given: "Ana" },
      { kind: "person", family: "Prvi", given: "A" },
    ]);
  });

  it("RIS has no grouping: a comma in a family name is read at the first comma (format boundary)", () => {
    const ris = serializeBibliography("ris", [chapter]);
    expect(ris).toContain("AU  - Kovač, ml., Ana");
    expect(ok(parseBibliography("ris", ris, TODAY)).entries[0]?.entry.draft.authors[0]).toEqual({
      kind: "person",
      family: "Kovač",
      given: "ml., Ana",
    });
  });
});

describe("judgeCandidate (SRV-LIT-UVOZ-ATOM: one candidate against the list read under the lock)", () => {
  const known = (n: number) => ({
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    doi: n === 0 ? "10.9999/izmisljeno.0" : null,
    title: `Izmišljeni izvor ${n}`,
  });
  const full = Array.from({ length: MAX_DOCUMENT_SOURCES }, (_, n) => known(n));

  it("is new while the list has room and nothing repeats", () => {
    expect(judgeCandidate({ doi: null, title: "Posve nov izvor" }, [])).toBeNull();
    expect(
      judgeCandidate({ doi: "10.9999/novo", title: "Posve nov izvor" }, full.slice(0, -1)),
    ).toBeNull();
  });

  it("finds a repeat by DOI before title, in the spelling of the list", () => {
    expect(
      judgeCandidate(
        { doi: "10.9999/IZMISLJENO.0", title: "Izmišljeni izvor 3" },
        full.slice(0, 5),
      ),
    ).toEqual({ of: known(0).id, by: "doi" });
    expect(judgeCandidate({ doi: null, title: "IZMIŠLJENI izvor 3!" }, full.slice(0, 5))).toEqual({
      of: known(3).id,
      by: "title",
    });
  });

  it("answers list_full only at the bound, and a repeat still wins over a full list", () => {
    expect(judgeCandidate({ doi: null, title: "Posve nov izvor" }, full)).toEqual({
      reason: "list_full",
    });
    expect(judgeCandidate({ doi: null, title: "Izmišljeni izvor 499" }, full)).toEqual({
      of: known(499).id,
      by: "title",
    });
  });
});
