import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { normalizeText } from "./croatian-dates.ts";
import { htmlToText } from "./html-text.ts";
import { pdfToText } from "./pdf-text.ts";
import { describeUnread, findUnread, flatten } from "./unread-rest.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const ENTRY = /\d{1,2}\.–\d{1,2}\.\d{1,2}\. ZIMSKI ISPITNI ROK/g;
const KNOWN = /\d{1,2}\. blagdan/g;
const MONTH = /[A-Z]+ \d{4}\./;

describe("flatten", () => {
  it("gives exactly the normalised text the rules match on, for every saved snapshot", async () => {
    const pdf = (await pdfToText(new Uint8Array(fixture("fpz-akademski-kalendar.pdf")))) ?? "";
    for (const raw of [
      pdf,
      htmlToText(fixture("fpz-ispitni-rokovi.html").toString("utf8")),
      htmlToText(fixture("erf-ispiti.html").toString("utf8")),
      "  a  b .\n24.-\n28.8. – x−y  ",
    ]) {
      const flat = flatten(raw);
      expect(flat.text).toBe(normalizeText(raw));
      expect(flat.line).toHaveLength(flat.text.length);
    }
  });

  it("keeps the source line of each character across a joined line break", () => {
    const flat = flatten("A 24.-\n28.8. B\nC");
    expect(flat.text).toBe("A 24.–28.8. B C");
    expect(flat.text[flat.text.indexOf("28")]).toBe("2");
    expect(flat.line[flat.text.indexOf("A")]).toBe(0);
    expect(flat.line[flat.text.indexOf("28")]).toBe(1);
    expect(flat.line[flat.text.indexOf("C")]).toBe(2);
  });
});

describe("findUnread: a whitelist, every line is read in full or goes to a person", () => {
  const run = (raw: string) => findUnread(raw, { entries: [ENTRY, KNOWN], lines: [MONTH] });

  it("accepts lines read in full by an entry or a known line, with only separators left", () => {
    expect(run("1.–26.2. ZIMSKI ISPITNI ROK\nOZUJAK 2027.\n\n3. blagdan")).toEqual([]);
    expect(run("1.–26.2. ZIMSKI\nISPITNI ROK.\n3. blagdan;")).toEqual([]);
  });

  it("reports text after, before and inside a wrapped entry, brackets included", () => {
    expect(run("1.–26.2. ZIMSKI ISPITNI ROK (samo za diplomske studije)")).toEqual([
      { kind: "rest", text: "(samo za diplomske studije)" },
    ]);
    expect(run("Diplomski studij: 1.–26.2. ZIMSKI ISPITNI ROK")).toEqual([
      { kind: "rest", text: "Diplomski studij:" },
    ]);
    expect(run("1.–26.2. ZIMSKI\nISPITNI ROK 2. god.")).toEqual([
      { kind: "rest", text: "2. god." },
    ]);
    expect(run("(1.–26.2. ZIMSKI ISPITNI ROK)")).toEqual([{ kind: "rest", text: "( )" }]);
  });

  it("reports every line no rule reads, whatever its words, wherever it is", () => {
    for (const line of [
      "Isključivo za redovite studente.",
      "(diplomski studij)",
      "nema nastave",
      "Rokovi vrijede samo za ponavljače.",
      "7",
    ]) {
      expect(run(`1.–26.2. ZIMSKI ISPITNI ROK\n${line}\n3. blagdan`), line).toEqual([
        { kind: "unknown", text: line },
      ]);
      expect(run(`${line}\n\nOZUJAK 2027.`), line).toEqual([{ kind: "unknown", text: line }]);
    }
  });

  it("matches a known line only in full", () => {
    expect(run("OZUJAK 2027. samo za ponavljače")).toEqual([
      { kind: "unknown", text: "OZUJAK 2027. samo za ponavljače" },
    ]);
  });

  it("describes each kind in the same words for every source", () => {
    expect(describeUnread("X", { kind: "rest", text: "a" })).toBe(
      "X: ostatak retka uz prepoznati unos nije prepoznat: „a”",
    );
    expect(describeUnread("X", { kind: "unknown", text: "b".repeat(200) })).toMatch(
      /^X: redak nije prepoznat: „b{157}…”$/,
    );
  });
});
