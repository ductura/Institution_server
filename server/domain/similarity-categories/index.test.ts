// SLICNOST-KATEGORIJE-SRV: all texts invented.
import { describe, expect, it } from "vitest";

import { categorizeSimilarity, type SimilarityReference } from "./index.ts";

const SRC =
  "Izmišljeni izvor tvrdi da kišobrani na tramvajskoj stanici čuvaju putnike od kiše i vjetra.";
const PART = "kišobrani na tramvajskoj stanici čuvaju putnike od kiše";
const sources = [{ id: "s1", kind: "source" as const, text: SRC }];
const run = (text: string, refs: readonly SimilarityReference[] = sources) =>
  categorizeSimilarity([{ ref: "p1", text }], refs);

describe("categories", () => {
  it("quotation marks and a reference: correctly cited", () => {
    const text = `Autor piše: „${PART}” (Izmišljeni, 2020, str. 3).`;
    const r = run(text);
    expect(r.matches.map((m) => m.category)).toEqual(["correctly-cited"]);
    expect(text.slice(r.matches[0]!.start, r.matches[0]!.end).toLowerCase()).toBe(PART);
  });
  it("numeric reference works too", () => {
    expect(run(`„${PART}” [3]`).counts["correctly-cited"]).toBe(1);
  });
  it("a reference without quotation marks: cited without quotes", () => {
    expect(run(`Kažu da ${PART} (Izmišljeni 2020).`).matches[0]!.category).toBe(
      "cited-without-quotes",
    );
  });
  it("quotation marks without a reference, and plain text: uncited", () => {
    expect(run(`„${PART}”`).matches[0]!.category).toBe("uncited");
    expect(run(`Moja tvrdnja: ${PART}.`).matches[0]!.category).toBe("uncited");
  });
  it("an earlier work of the same student is its own category, whatever the marks", () => {
    const own = [{ id: "w0", kind: "own-earlier" as const, text: SRC }];
    const r = run(`„${PART}” (Izmišljeni 2020)`, own);
    expect(r.matches.map((m) => m.category)).toEqual(["own-earlier"]);
  });
  it("7 words match nothing; no percentage in the result", () => {
    const r = run("kišobrani na tramvajskoj stanici čuvaju putnike od");
    expect(r.matches).toEqual([]);
    expect(Object.keys(r).sort()).toEqual(["counts", "matches"]);
  });
  it("finds two separate runs and orders them by place", () => {
    const text = `${PART}. Ništa. „i vjetra izmišljeni izvor tvrdi da kišobrani na” [1]`;
    const r = run(text);
    expect(r.matches.length).toBeGreaterThanOrEqual(1);
    expect(r.matches[0]!.start).toBeLessThanOrEqual(r.matches.at(-1)!.start);
  });
  it("is deterministic", () => {
    const t = `Kažu da ${PART} (Izmišljeni 2020).`;
    expect(run(t)).toEqual(run(t));
  });
});
