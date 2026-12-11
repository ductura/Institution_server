// L-01/L-02: LaTeX decoding of the BibTeX importer, after the table moved to code points (O1, #1502).
// Synthetic data only. No dependencies beyond the existing unit-test project.
import { describe, expect, it } from "vitest";
import { parseBibliography } from "./index.ts";
import { unLatex } from "./text.ts";

const TODAY = "2026-12-11";

// Independent, literal expectations: do not generate expected text from LATEX.
const accentCases = [
  [String.raw`{\v c}`, "č"],
  [String.raw`{\v{C}}`, "Č"],
  [String.raw`{\'c}`, "ć"],
  [String.raw`{\'{C}}`, "Ć"],
  [String.raw`{\v s}`, "š"],
  [String.raw`{\v S}`, "Š"],
  [String.raw`{\v{z}}`, "ž"],
  [String.raw`{\v{Z}}`, "Ž"],
  [String.raw`{\dj}`, "đ"],
  [String.raw`{\DJ}`, "Đ"],
  [String.raw`{\"o}`, "ö"],
  [String.raw`{\c c}`, "ç"],
  [String.raw`{\H{o}}`, "ő"],
  [String.raw`{\ss}`, "ß"],
  [String.raw`{\ae}`, "æ"],
  [String.raw`{\OE}`, "Œ"],
  [String.raw`{\l}`, "ł"],
  [String.raw`{\AA}`, "Å"],
  [String.raw`{\o}`, "ø"],
  [String.raw`A--B`, "A–B"],
];

describe("bibliography LaTeX decoder semantics", () => {
  it.each(accentCases)("decodes %s to its exact Unicode value", (input, expected) => {
    const value = unLatex(input);
    expect(value).toBe(expected);
    expect(value).toBe(value.normalize("NFC"));
  });

  it("preserves decoded diacritics in actual parsed bibliographic fields", () => {
    const file = String.raw`@incollection{synthetic,
      author={Kova{\v c}, Ana and {Udruga Izmi{\v s}ljena}},
      editor={{\DJ}uri{\'c}, Ivo},
      title={Izmi{\v s}ljena pri{\v c}a o {\v z}iru},
      booktitle={Zbornik},
      publisher={Naklada},
      address={Grad},
      year={2020}
    }`;
    const result = parseBibliography("bibtex", file, TODAY);
    if (!result.ok) throw new Error("synthetic BibTeX refused");
    expect(result.rejected).toEqual([]);
    expect(result.entries).toHaveLength(1);
    expect(result.entries[0]?.entry.draft).toMatchObject({
      type: "chapter",
      title: "Izmišljena priča o žiru",
      authors: [
        { kind: "person", family: "Kovač", given: "Ana" },
        { kind: "organization", name: "Udruga Izmišljena" },
      ],
      editors: [{ family: "Đurić", given: "Ivo" }],
    });
  });

  it("leaves ordinary RIS and CSL-JSON field punctuation intact", () => {
    const title = "Izmišljeno {ABC} A~B";
    const ris = `TY  - BOOK\nAU  - Žurić, Ćiro\nTI  - ${title}\nPY  - 2021\nER  - \n`;
    const csl = JSON.stringify([
      {
        type: "book",
        title,
        author: [{ family: "Žurić", given: "Ćiro" }],
        issued: { "date-parts": [[2021]] },
      },
    ]);
    for (const parsed of [
      parseBibliography("ris", ris, TODAY),
      parseBibliography("csl-json", csl, TODAY),
    ]) {
      if (!parsed.ok) throw new Error("synthetic plain-text bibliography refused");
      expect(parsed.entries).toHaveLength(1);
      expect(parsed.rejected).toEqual([]);
      expect(parsed.entries[0]?.entry.draft).toMatchObject({
        title,
        authors: [{ kind: "person", family: "Žurić", given: "Ćiro" }],
      });
    }
  });
});
