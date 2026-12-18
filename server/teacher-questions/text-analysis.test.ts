// The rules against the real tools of server/text-analysis (RAZ-2), not only the fake:
// the written form of a term must stay paired with the folded word it came from.
import { describe, expect, it } from "vitest";

import { foldHr, splitSentences, stemHr, wordsOf } from "../text-analysis/index.ts";

import type { TextTools } from "./text-tools.ts";
import { findCandidates, writtenWords, type WorkBlock } from "./triggers.ts";

// Every text here is invented for the tests (no student work, no real person).
const tools: TextTools = { splitSentences, fold: foldHr, words: wordsOf, stem: stemHr };
const p = (text: string): WorkBlock => ({ kind: "paragraph", text });
const h = (text: string): WorkBlock => ({ kind: "heading", text });

const CARON = String.fromCodePoint(0x30c);
const SAMPLES = [
  "Đačka zadruga, 12 članova i 3,5 % rasta: ključni čimbenici!",
  "Čimbenik-Ćup; Šuma/Žaba (2019) [3] — kraj…",
  "Đurđevak i džep.".normalize("NFD"),
  `Znak bez slova: ${CARON}c i c${CARON}, pa ${CARON} sam.`,
  "  ",
  "",
];

describe("writtenWords with the text-analysis tools", () => {
  it.each(SAMPLES)("gives exactly the words of wordsOf, in order: %j", (text) => {
    expect(writtenWords(text, tools).map((w) => w.word)).toEqual(wordsOf(text));
  });

  it("pairs every word with the token it was written as", () => {
    const pairs = writtenWords("Đačka zadruga, 12 članova.", tools);
    expect(pairs).toEqual([
      { word: "djacka", written: "đačka" },
      { word: "zadruga", written: "zadruga" },
      { word: "12", written: "12" },
      { word: "clanova", written: "članova" },
    ]);
    for (const { word, written } of pairs) expect(foldHr(written)).toBe(word);
  });

  it("keeps a word written in NFD whole and shows it in NFC", () => {
    const pairs = writtenWords("Čimbenik raste.".normalize("NFD"), tools);
    expect(pairs.map((w) => w.word)).toEqual(["cimbenik", "raste"]);
    expect(pairs[0]!.written).toBe("čimbenik");
  });
});

describe("findCandidates with the text-analysis tools", () => {
  it("shows an undefined term as written, also from a text in NFD", () => {
    const text = [
      "Đačka mikromobilnost mijenja škole.",
      "Gradska mikromobilnost raste svake sezone. Mikromobilnost traži nove staze.",
    ];
    for (const form of ["NFC", "NFD"] as const) {
      const blocks = text.map((t) => p(t.normalize(form)));
      const terms = findCandidates(blocks, tools)
        .filter((c) => c.kind === "undefinedTerm")
        .map((c) => c.params.term);
      expect(terms, form).toEqual(["mikromobilnost"]);
    }
  });

  it("shows terms new in the conclusion with their diacritics", () => {
    const blocks = [
      h("Uvod"),
      p("Gradski bicikli olakšavaju kretanje."),
      h("Zaključak"),
      p("Gradski bicikli olakšavaju kretanje i poboljšavaju društveni život.".normalize("NFD")),
    ];
    const terms = findCandidates(blocks, tools)
      .filter((c) => c.kind === "newInConclusion")
      .map((c) => c.params.term);
    expect(terms).toEqual(["poboljšavaju", "društveni"]);
  });
});
