import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { normalizeText } from "./croatian-dates.ts";
import { htmlToText } from "./html-text.ts";
import { pdfToText } from "./pdf-text.ts";
import { describeUnread, findUnread, flatten, RESTRICTION_WORDS } from "./unread-rest.ts";

const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
const ENTRY = /\d{1,2}\.–\d{1,2}\.\d{1,2}\. ZIMSKI ISPITNI ROK/g;
const ITEM = /^(?:\d{1,2}\.|[A-Z]+ \d{4}\.$)/;

describe("flatten", () => {
  it("gives exactly the normalised text the rules match on, for every saved snapshot", async () => {
    const pdf = (await pdfToText(new Uint8Array(fixture("fpz-akademski-kalendar.pdf")))) ?? "";
    for (const raw of [
      pdf,
      htmlToText(fixture("fpz-ispitni-rokovi.html").toString("utf8")),
      htmlToText(fixture("erf-ispiti.html").toString("utf8")),
      "  a  b .\n24.-\n28.8. – x−y  ",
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

describe("findUnread: text a rule did not consume never vanishes", () => {
  const run = (raw: string) =>
    findUnread(flatten(raw), [ENTRY], { nextLineStarts: ITEM, restriction: RESTRICTION_WORDS });

  it("accepts an entry whose lines hold nothing else, or only punctuation", () => {
    expect(run("1.–26.2. ZIMSKI ISPITNI ROK\nOZUJAK 2027.")).toEqual([]);
    expect(run("(1.–26.2. ZIMSKI ISPITNI ROK).\n3. blagdan")).toEqual([]);
  });

  it("reports text after, before and inside a wrapped entry", () => {
    expect(run("1.–26.2. ZIMSKI ISPITNI ROK (samo za diplomske studije)")).toEqual([
      { kind: "rest", text: "(samo za diplomske studije)" },
    ]);
    expect(run("Diplomski studij: 1.–26.2. ZIMSKI ISPITNI ROK")).toEqual([
      { kind: "rest", text: "Diplomski studij:" },
    ]);
    expect(run("1.–26.2. ZIMSKI\nISPITNI ROK 2. god.")).toEqual([
      { kind: "rest", text: "2. god." },
    ]);
  });

  it("reports a line under an entry that does not start a new item", () => {
    expect(run("1.–26.2. ZIMSKI ISPITNI ROK\n(diplomski studij)\n3. blagdan")).toEqual([
      { kind: "continuation", text: "(diplomski studij)" },
    ]);
  });

  it("reports a restriction on a line no rule read, wherever it is", () => {
    expect(run("Rokovi vrijede samo za ponavljače.\n\n1.–26.2. ZIMSKI ISPITNI ROK")).toEqual([
      { kind: "restriction", text: "Rokovi vrijede samo za ponavljače." },
    ]);
    expect(run("3. blagdan\nnema nastave")).toEqual([]);
  });

  it("describes each kind in the same words for every source", () => {
    expect(describeUnread("X", { kind: "rest", text: "a" })).toBe(
      "X: ostatak retka uz prepoznati unos nije prepoznat: „a”",
    );
    expect(describeUnread("X", { kind: "continuation", text: "b".repeat(200) })).toMatch(
      /^X: redak ispod prepoznatog unosa nije prepoznat: „b{157}…”$/,
    );
    expect(describeUnread("X", { kind: "restriction", text: "c" })).toContain(
      "redak s ograničenjem nije prepoznat",
    );
  });
});
