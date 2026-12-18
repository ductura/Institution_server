import { describe, expect, it } from "vitest";

import { teacherQuestionsHr } from "../../locales/index.ts";

import { fakeTextTools as tools } from "./fake-text-tools.ts";
import { QUESTION_KINDS, type QuestionKind } from "./kinds.ts";
import { findCandidates, MAX_QUOTE, MAX_TERMS, quoteOf, type WorkBlock } from "./triggers.ts";

// Every text here is invented for the tests (no student work, no real person).
const p = (text: string): WorkBlock => ({ kind: "paragraph", text });
const h = (text: string): WorkBlock => ({ kind: "heading", text });
const kinds = (blocks: WorkBlock[]): QuestionKind[] =>
  findCandidates(blocks, tools).map((c) => c.kind);

describe("sentence rules", () => {
  it("asks about research mentioned without a citation", () => {
    expect(kinds([p("Istraživanja pokazuju da gradski bicikli smanjuju gužve.")])).toEqual([
      "unsourcedResearch",
    ]);
    expect(kinds([p("Poznato je da je pješačenje zdravo.")])).toEqual(["unsourcedResearch"]);
  });

  it("asks nothing when the same sentence carries a citation", () => {
    expect(
      kinds([p("Istraživanja pokazuju da gradski bicikli smanjuju gužve (Kovač, 2019).")]),
    ).toEqual([]);
    expect(kinds([p("Istraživanja pokazuju da gradski bicikli smanjuju gužve [3].")])).toEqual([]);
    expect(kinds([p("U anketi je sudjelovalo 42 % ispitanika (Kovač, 2021).")])).toEqual([]);
  });

  it("asks where a number comes from, but not about a bare year", () => {
    expect(kinds([p("Gradski bicikl koristi 37 % stanovnika.")])).toEqual(["unsourcedNumber"]);
    expect(kinds([p("Mreža ima 1,5 milijuna korisnika.")])).toEqual(["unsourcedNumber"]);
    expect(kinds([p("Sustav je uveden 2015. godine u tri grada.")])).toEqual([]);
  });

  it("asks about absolute claims and steps of reasoning", () => {
    expect(kinds([p("Bicikl je uvijek najbrži način prijevoza u gradu.")])).toEqual([
      "absoluteClaim",
    ]);
    expect(kinds([p("Stoga gradovi trebaju više biciklističkih staza.")])).toEqual([
      "conclusionStep",
    ]);
    expect(kinds([p("Iz toga slijedi da staze treba širiti.")])).toEqual(["conclusionStep"]);
  });

  it("reads a text written without diacritics the same way", () => {
    expect(kinds([p("Istrazivanja pokazuju da su bicikli brzi.")])).toEqual(["unsourcedResearch"]);
    expect(kinds([p("Bicikl je iskljucivo gradsko vozilo.")])).toEqual(["absoluteClaim"]);
  });

  it("does not take a word inside a longer word", () => {
    expect(kinds([p("Uvijekovanje nije riječ, a nikadašnji također nije.")])).toEqual([]);
  });

  it("gives one question per sentence, by precedence, and none for a heading", () => {
    expect(kinds([p("Istraživanja pokazuju da uvijek 40 % vozača kasni.")])).toEqual([
      "unsourcedResearch",
    ]);
    expect(kinds([h("Stoga uvijek 40 %")])).toEqual([]);
  });
});

describe("term rules", () => {
  it("asks for the definition of a frequent term that is never defined", () => {
    const blocks = [
      p("Mikromobilnost mijenja gradove."),
      p("Gradska mikromobilnost raste svake sezone. Mikromobilnost traži nove staze."),
    ];
    const found = findCandidates(blocks, tools).filter((c) => c.kind === "undefinedTerm");
    expect(found).toHaveLength(1);
    expect(found[0]!.params.term).toBe("mikromobilnost");
    expect(found[0]!.anchor).toEqual({ block: 0, start: 0, end: 31 });
  });

  it("asks nothing when a sentence defines the term", () => {
    const blocks = [
      p("Mikromobilnost se odnosi na prijevoz laganim vozilima."),
      p("Gradska mikromobilnost raste svake sezone. Mikromobilnost traži nove staze."),
    ];
    expect(kinds(blocks)).not.toContain("undefinedTerm");
  });

  it("asks about a term that first appears in the conclusion", () => {
    const blocks = [
      h("Uvod"),
      p("Gradski bicikli olakšavaju kretanje."),
      h("Zaključak"),
      p("Ukratko, gradski bicikli olakšavaju kretanje i podižu kvalitetu stanovanja."),
    ];
    const found = findCandidates(blocks, tools)
      .filter((c) => c.kind === "newInConclusion")
      .map((c) => c.params.term);
    expect(found).toEqual(["podižu", "kvalitetu", "stanovanja"]);
  });

  it("caps term questions at MAX_TERMS", () => {
    const words = ["autobusi", "tramvaji", "trotineti", "vlakovima", "brodovima"];
    const blocks = [
      h("Uvod"),
      p("Gradski prijevoz."),
      h("Zaključak"),
      p(`Spominjemo ${words.join(" ")}.`),
    ];
    expect(findCandidates(blocks, tools).filter((c) => c.kind === "newInConclusion")).toHaveLength(
      MAX_TERMS,
    );
  });
});

describe("section rule", () => {
  const long = "Ovo je rečenica koja ima točno deset riječi u sebi sada. ".repeat(4);

  it("asks about a section much shorter than the rest", () => {
    const blocks = [h("Uvod"), p(long), h("Metoda"), p("Kratko."), h("Rasprava"), p(long)];
    const found = findCandidates(blocks, tools).filter((c) => c.kind === "thinSection");
    expect(found.map((c) => c.params.heading)).toEqual(["Metoda"]);
    expect(found[0]!.anchor).toEqual({ block: 2, start: 0, end: 6 });
  });

  it("asks nothing with fewer than three sections", () => {
    expect(kinds([h("Uvod"), p(long), h("Metoda"), p("Kratko.")])).not.toContain("thinSection");
  });
});

describe("findCandidates", () => {
  it("returns nothing for an empty work and a work of blank blocks", () => {
    expect(findCandidates([], tools)).toEqual([]);
    expect(findCandidates([p(""), p("   "), h("")], tools)).toEqual([]);
  });

  it("anchors each question on its sentence, in document order", () => {
    const text = "Prva rečenica je mirna. Bicikl je uvijek brži.";
    const found = findCandidates([p("Uvodni odlomak."), p(text)], tools);
    expect(found).toEqual([
      {
        kind: "absoluteClaim",
        messageKey: "teacherQuestions.absoluteClaim",
        params: { quote: "Bicikl je uvijek brži." },
        anchor: { block: 1, start: 24, end: text.length },
      },
    ]);
    expect(text.slice(found[0]!.anchor.start, found[0]!.anchor.end)).toBe("Bicikl je uvijek brži.");
  });

  it("is deterministic", () => {
    const blocks = [p("Istraživanja pokazuju da 30 % ljudi vozi bicikl. Stoga treba više staza.")];
    expect(findCandidates(blocks, tools)).toEqual(findCandidates(blocks, tools));
  });
});

describe("quoteOf", () => {
  it("folds whitespace and cuts a long sentence at a word", () => {
    expect(quoteOf("  Dvije \n riječi  ")).toBe("Dvije riječi");
    const q = quoteOf("riječ ".repeat(60));
    expect(q.length).toBeLessThanOrEqual(MAX_QUOTE);
    expect(q.endsWith("riječ…")).toBe(true);
  });
});

describe("templates", () => {
  it("has a Croatian template for every kind, with the placeholders its rule fills", () => {
    expect(Object.keys(teacherQuestionsHr).sort()).toEqual([...QUESTION_KINDS].sort());
    for (const kind of QUESTION_KINDS) {
      expect(teacherQuestionsHr[kind]).toMatch(/\{(quote|term|heading)\}/u);
    }
  });
});
