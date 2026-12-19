// Pseudonymization before the AI provider (AI-PSEUDONIMIZACIJA-SRV). Every
// person, address and number here is invented: the names are made up, the
// e-mail domains are .invalid and the numbers are synthetic sequences.
import { describe, expect, it } from "vitest";

import {
  createPseudonymizer,
  isValidOib,
  labelledNamesOf,
  nameWordsOf,
  personalNamesOf,
  PSEUDONYM_NAMES_MAX,
  PSEUDONYM_PATTERN,
} from "./pseudonymization.ts";

/** Ten synthetic digits and their OIB check digit (ISO 7064 MOD 11,10). */
function syntheticOib(ten: string): string {
  let rest = 10;
  for (const digit of ten) {
    rest = (rest + Number(digit)) % 10;
    if (rest === 0) rest = 10;
    rest = (rest * 2) % 11;
  }
  return `${ten}${(11 - rest) % 10}`;
}

const OIB = syntheticOib("1234567890");
const WRONG_OIB = `${OIB.slice(0, 10)}${(Number(OIB[10]) + 1) % 10}`;
const JMBAG = "0000000001";
const EMAIL = "petra.primjeric@student.invalid";

const placeholders = (text: string) => [...text.matchAll(PSEUDONYM_PATTERN)].map((m) => m[0]);

describe("isValidOib", () => {
  it("holds for the check digit and for nothing else", () => {
    expect(isValidOib(OIB)).toBe(true);
    expect(isValidOib(WRONG_OIB)).toBe(false);
    expect(isValidOib(OIB.slice(0, 10))).toBe(false);
    expect(isValidOib(`${OIB}0`)).toBe(false);
    expect(isValidOib("1234567890a")).toBe(false);
  });
});

describe("numbers and addresses", () => {
  it("masks an e-mail, an OIB with a valid check digit and a ten-digit JMBAG", () => {
    const p = createPseudonymizer([]);
    const masked = p.mask(`Kontakt ${EMAIL}, OIB ${OIB}, JMBAG ${JMBAG}.`);
    expect(masked).toBe("Kontakt [EMAIL_1], OIB [OIB_1], JMBAG [JMBAG_1].");
    for (const secret of [EMAIL, OIB, JMBAG, "primjeric"]) expect(masked).not.toContain(secret);
  });

  it("leaves eleven digits whose check digit fails, and digit runs of other lengths", () => {
    const p = createPseudonymizer([]);
    const text = `Broj ${WRONG_OIB}, godina 2026, ISBN 978953000000, 123456789.`;
    expect(p.mask(text)).toBe(text);
    expect(p.size).toBe(0);
  });

  it("never masks digits that are part of a longer word or number", () => {
    const p = createPseudonymizer([]);
    const text = `oznakaA${JMBAG} ${JMBAG}9 x${OIB}`;
    expect(p.mask(text)).toBe(text);
  });
});

describe("names", () => {
  it("masks a known name whole, reversed, in its case forms and in capitals", () => {
    const p = createPseudonymizer(["Ana Testić"]);
    const masked = p.mask(
      "Ana Testić piše. Pitao sam Anu Testić. Testić Ana. ANA TESTIĆ. Testićeva teza. Ani je rekao.",
    );
    expect(masked).not.toMatch(/Ana|Anu|Ani|Testić|TESTIĆ|ANA/u);
    expect(placeholders(masked)).toHaveLength(6);
  });

  it("never masks a lower-case word that only looks like a name", () => {
    const p = createPseudonymizer(["Ana Testić", "Zora Primjer"]);
    const text = "ana je riječ; zora sviće; primjer slijedi.";
    expect(p.mask(text)).toBe(text);
  });

  it("does not take a longer different word for a name word", () => {
    const p = createPseudonymizer(["Ivo Horvatek"]);
    expect(p.mask("Horvatekovićeva knjiga")).toBe("Horvatekovićeva knjiga");
  });

  it("masks each part of a hyphenated surname on its own, in its case forms", () => {
    const p = createPseudonymizer(["Ana Kovač-Horvat"]);
    const text = "Ana Kovač-Horvat piše. Horvat tvrdi, Kovaču to nije jasno, s Horvatom se slaže.";
    const masked = p.mask(text);
    expect(masked).not.toMatch(/Kovač|Horvat|Ana/u);
    expect(p.restore(masked)).toBe(text);
  });

  it("masks the forms of a name with a fleeting a, and not the short stem alone", () => {
    const p = createPseudonymizer(["Petar Kos", "Aleksandar Izmišljeni"]);
    const text = "Petar je pisao Petru; s Petrom i Aleksandrom, bez Aleksandra. Petr ostaje.";
    const masked = p.mask(text);
    expect(masked).not.toMatch(/Petar|Petru|Petrom|Aleksandrom|Aleksandra/u);
    expect(masked).toContain("Petr ostaje.");
    expect(p.restore(masked)).toBe(text);
  });

  it("learns the names a title page labels and masks them everywhere", () => {
    const p = createPseudonymizer([]);
    const masked = p.mask(
      [
        "Studentica: Petra Primjerić",
        "Mentor: izv. prof. dr. sc. Ivo Zamišljeni",
        "Zahvaljujem mentoru Zamišljenom i kolegici Petri.",
      ].join("\n"),
    );
    expect(masked).not.toMatch(/Petra|Petri|Primjerić|Ivo|Zamišljen/u);
    expect(masked).toContain("Studentica: [OSOBA_");
    expect(masked).toContain("izv. prof. dr. sc. [OSOBA_");
  });

  it("learns a name after an academic title without a label", () => {
    expect(labelledNamesOf("Kako kaže prof. dr. sc. Marko Izmišljeni, tako je.")).toEqual([
      "Marko Izmišljeni",
    ]);
    expect(labelledNamesOf("dr. 2005, str. 4")).toEqual([]);
  });

  it("a label stops at the next label on the same line", () => {
    expect(labelledNamesOf("Student: Ana Testić Mentor: Ivo Zamišljeni")).toEqual([
      "Ana Testić",
      "Ivo Zamišljeni",
    ]);
  });

  it("learns at most PSEUDONYM_NAMES_MAX names", () => {
    const many = Array.from(
      { length: PSEUDONYM_NAMES_MAX + 5 },
      (_, i) => `Ime Prezime${"x".repeat(i + 1)}`,
    );
    const p = createPseudonymizer(many);
    const last = many.at(-1)!.split(" ")[1]!;
    expect(p.mask(last)).toBe(last);
  });
});

describe("hostile input", () => {
  // Each case took about five seconds when the e-mail pattern was tried at
  // every position of one long run; the work text may be 96 KiB.
  it.each([
    ["one long run of letters", "a".repeat(100_000)],
    ["one long run of digits", "1".repeat(100_000)],
    ["one long run of dots and letters", "a.".repeat(50_000)],
    ["many at signs", "a@".repeat(50_000)],
    ["many titles", "prof. ".repeat(16_000)],
  ])("%s is masked in linear time", { timeout: 1_500 }, (_name, text) => {
    const p = createPseudonymizer(["Ana Testić", "Ivo Zamišljeni"]);
    expect(p.restore(p.mask(text))).toBe(text);
  });
});

describe("restoration", () => {
  it("gives back exactly the text that was masked", () => {
    const p = createPseudonymizer(["Ana Testić"]);
    const text = `Mentor: Ivo Zamišljeni\nAnu Testić (${EMAIL}, ${OIB}, ${JMBAG}) vodi Zamišljeni.`;
    const masked = p.mask(text);
    expect(p.restore(masked)).toBe(text);
  });

  it("one surface form keeps one placeholder across the texts of a request", () => {
    const p = createPseudonymizer(["Ana Testić"]);
    const first = p.mask(`Ana Testić, ${EMAIL}`);
    const second = p.mask(`Rezultat pretrage spominje Ana Testić i ${EMAIL}.`);
    expect(placeholders(first)).toEqual(placeholders(second));
    expect(p.restore("Odgovor za [OSOBA_1] na [EMAIL_1].")).toBe(
      `Odgovor za Ana Testić na ${EMAIL}.`,
    );
  });

  it("a placeholder the table does not hold stays as it is", () => {
    const p = createPseudonymizer(["Ana Testić"]);
    p.mask("Ana Testić");
    expect(p.restore("[OSOBA_9] i [EMAIL_1] i [OSOBA_1]")).toBe(
      "[OSOBA_9] i [EMAIL_1] i Ana Testić",
    );
  });

  it("a placeholder already in the text is never issued, so it is never restored into a person", () => {
    const p = createPseudonymizer(["Ana Testić"]);
    const masked = p.mask("Oznaka [OSOBA_1] ostaje, a Ana Testić se skriva.");
    expect(masked).toBe("Oznaka [OSOBA_1] ostaje, a [OSOBA_2] se skriva.");
    expect(p.restore(masked)).toBe("Oznaka [OSOBA_1] ostaje, a Ana Testić se skriva.");
  });

  it("a text with nothing personal is unchanged", () => {
    const p = createPseudonymizer(["Ana Testić"]);
    const text = "Izmišljeni odlomak o vodenim mlinovima na izmišljenoj rijeci Vodenki.";
    expect(p.mask(text)).toBe(text);
    expect(p.restore(text)).toBe(text);
  });
});

describe("personalNamesOf and nameWordsOf", () => {
  it("splits joined names, drops titles, empty values and repeats", () => {
    expect(
      personalNamesOf([
        "prof. dr. sc. Ivo Zamišljeni, Ana Testić",
        null,
        "",
        "ana testić",
        undefined,
      ]),
    ).toEqual(["Ivo Zamišljeni", "Ana Testić"]);
  });

  it("keeps a hyphenated surname whole and drops initials", () => {
    expect(nameWordsOf("A. Ana Testić-Primjer")).toEqual(["Ana", "Testić-Primjer"]);
  });
});
