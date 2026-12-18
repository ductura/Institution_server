import { fc, test } from "@fast-check/vitest";
import { describe, expect, it } from "vitest";

import { splitSentences } from "./index.ts";

// Invented sentences only (docs/CODE_STYLE.md: no real works).
const texts = (block: string) => splitSentences(block).map((s) => s.text);

describe("splitSentences", () => {
  it("splits at a full stop, a question and an exclamation followed by a new sentence", () => {
    expect(
      texts(
        "Cilj rada je opisati metodu. Koristi se anketa! Je li uzorak dovoljan? Rezultati slijede.",
      ),
    ).toEqual([
      "Cilj rada je opisati metodu.",
      "Koristi se anketa!",
      "Je li uzorak dovoljan?",
      "Rezultati slijede.",
    ]);
  });
  it("does not split after an abbreviation, an initial or a company form", () => {
    expect(
      texts(
        "Ispitani su npr. studenti i sl. skupine. Autor I. Probni navodi to. Tvrtka d.o.o. Nova posluje.",
      ),
    ).toEqual([
      "Ispitani su npr. studenti i sl. skupine.",
      "Autor I. Probni navodi to.",
      "Tvrtka d.o.o. Nova posluje.",
    ]);
  });
  it("does not split when the next word is in lower case, as after an ordinal date", () => {
    expect(texts("Anketa je provedena 1. svibnja 2026. godine. Sudjelovalo je 40 osoba.")).toEqual([
      "Anketa je provedena 1. svibnja 2026. godine.",
      "Sudjelovalo je 40 osoba.",
    ]);
  });
  it("keeps closing quotes and brackets with the sentence they close", () => {
    expect(
      texts("Autor kaže: „Metoda je nova.” Drugi se ne slažu (vidi niže.) Treći šute."),
    ).toEqual(["Autor kaže: „Metoda je nova.”", "Drugi se ne slažu (vidi niže.)", "Treći šute."]);
  });
  it("ends at an ellipsis and at a run of marks", () => {
    expect(texts("Pitanje ostaje otvoreno… Zašto?! Odgovor slijedi.")).toEqual([
      "Pitanje ostaje otvoreno…",
      "Zašto?!",
      "Odgovor slijedi.",
    ]);
  });
  it("splits before a new sentence that starts with a digit or an opening quote", () => {
    expect(
      texts("Ispitano je deset osoba. 40 % njih odgovorilo je. „Dobro” je najčešći odgovor."),
    ).toEqual([
      "Ispitano je deset osoba.",
      "40 % njih odgovorilo je.",
      "„Dobro” je najčešći odgovor.",
    ]);
  });
  it("does not split a decimal number or a dot without a space after it", () => {
    expect(texts("Prosjek je 3.5 boda, a v2.0 je nova inačica.")).toEqual([
      "Prosjek je 3.5 boda, a v2.0 je nova inačica.",
    ]);
  });
  it("gives a heading or text without an ending as one sentence, and nothing for an empty block", () => {
    expect(texts("Uvod")).toEqual(["Uvod"]);
    expect(texts("   ")).toEqual([]);
  });
  it("counts ranges in code points, as origin segments do", () => {
    const [first, second] = splitSentences("Emoji 😀 stoji. Đak čita.");
    expect(first).toEqual({ start: 0, end: 14, text: "Emoji 😀 stoji." });
    expect(second).toEqual({ start: 15, end: 24, text: "Đak čita." });
  });
});

describe("splitSentences properties", () => {
  const block = fc
    .array(
      fc.constantFrom(
        "Ana",
        "čita",
        "npr.",
        "I.",
        "3.5",
        "2.",
        "rad",
        ".",
        "!",
        "?",
        "…",
        "„",
        "”",
        " ",
        "  ",
        "Novo",
        "😀",
      ),
      { maxLength: 40 },
    )
    .map((parts) => parts.join(" "));
  test.prop([block])(
    "ranges are ordered, inside the block, never empty, and hold exactly the block's text",
    (text) => {
      const points = [...text];
      const sentences = splitSentences(text);
      let last = 0;
      for (const s of sentences) {
        expect(s.start).toBeGreaterThanOrEqual(last);
        expect(s.end).toBeGreaterThan(s.start);
        expect(s.end).toBeLessThanOrEqual(points.length);
        expect(points.slice(s.start, s.end).join("")).toBe(s.text);
        expect(s.text).toBe(s.text.trim());
        last = s.end;
      }
      // Nothing but spaces is left out between and around the sentences.
      const kept = sentences
        .map((s) => s.text)
        .join("")
        .replace(/\s/gu, "");
      expect(kept).toBe(text.replace(/\s/gu, ""));
    },
  );
});
