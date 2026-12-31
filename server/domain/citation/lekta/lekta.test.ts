// FAK-4-SRV: the entries of the list of literature by the faculty's spec. `vectors.json` is what
// Lekta's own `formatFromSpec` printed for the same made-up sources and the packages here.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import type { IncompleteSource } from "../index.ts";
import { specEntry, type LektaCitationPackage } from "./index.ts";

const packageOf = (id: string) =>
  JSON.parse(
    readFileSync(new URL(`../../lekta/paketi/citati/${id}.json`, import.meta.url), "utf8"),
  ) as LektaCitationPackage;

const vectors = JSON.parse(readFileSync(new URL("./vectors.json", import.meta.url), "utf8")) as {
  sources: Record<string, IncompleteSource>;
  specs: Record<string, Record<string, string | null>>;
};
const { sources } = vectors;
const specs = Object.entries(vectors.specs);
const book = sources["book"]!;
const fpzg = packageOf("fpzg");

describe("the entry of a source by the faculty's citation spec", () => {
  it.each(specs)("%s prints what Lekta prints", (id, expected) => {
    const spec = packageOf(id);
    for (const [name, source] of Object.entries(sources))
      expect(specEntry(spec, source), name).toBe(expected[name]);
  });

  it("is the FPZG form for a book", () => {
    expect(specEntry(fpzg, book)).toBe(
      "Probni, Ana Marija (2021) Izmišljena knjiga. Zagreb: Probna naklada.",
    );
  });

  it("prints what the student typed as it stands", () => {
    const typed = { ...book, title: "Čekajući...", publisher: "Probna  a ,, b ( )" };
    expect(specEntry(fpzg, typed)).toBe(
      "Probni, Ana Marija (2021) Čekajući... Zagreb: Probna  a ,, b ( ).",
    );
    const web = { ...sources["web"]!, url: "https://x.example.invalid/a..b,,c" };
    expect(specEntry(fpzg, web)).toContain("https://x.example.invalid/a..b,,c");
  });

  it("keeps the letter of a work of the same author and year", () => {
    expect(specEntry(fpzg, { ...book, yearSuffix: "b" })).toContain("(2021b)");
  });

  it.each<[string, IncompleteSource]>([
    ["has no author", { ...book, authors: [] }],
    ["lacks a required field", { ...book, publisher: " " }],
    ["is of a type without a template", { ...book, type: "patent" }],
  ])("leaves a source that %s to the style family", (_what, source) => {
    expect(specEntry(fpzg, source)).toBeNull();
  });

  it("leaves a thesis of an unknown kind to the style family", () => {
    const thesis = { ...sources["thesis"]! };
    delete thesis.kindWord;
    expect(specEntry(fpzg, thesis)).toBeNull();
  });

  it("names the kind of the thesis", () => {
    const doctoral = { ...sources["thesis"]!, kindWord: "doktorska disertacija" };
    expect(specEntry(fpzg, doctoral)).toContain("neobjavljena doktorska disertacija");
  });

  it("leaves a pinned standard style to the style family", () => {
    expect(specEntry({ ...fpzg, ishod: "style-pin" }, book)).toBeNull();
  });

  it("numbers an entry with the marker of the spec, and not without one", () => {
    const marked = { ...fpzg, numeriranje: { referenceMarker: "[{n}]" } };
    expect(specEntry(marked, book, 3)).toMatch(/^\[3\] Probni/);
    expect(specEntry(fpzg, book, 3)).toBeNull();
  });
});
