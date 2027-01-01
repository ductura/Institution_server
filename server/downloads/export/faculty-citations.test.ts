// FAK-4-SRV: the literature of Word and ODT by the confirmed spec of the faculty, with the family's
// entry where the spec does not cover a source; without a spec the print is as before. Every value
// is invented.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import type { RichDocument } from "../../domain/index.ts";
import { styledCitations } from "./uncited.ts";
import { renderWorkDocx } from "./work-docx.ts";
import { renderWorkOdt } from "./work-odt.ts";

const { cases } = JSON.parse(
  readFileSync(new URL("../../domain/citation/examples.json", import.meta.url), "utf8"),
) as { cases: { name: string; document: RichDocument }[] };
const book = (id: string, extra: object) => ({
  id,
  type: "book",
  authors: [{ kind: "person", family: "Horvatinčić", given: "Iva" }],
  year: 2021,
  title: "Ogledna knjiga",
  ...extra,
});
const FULL = book("0000000a-bbbb-4bbb-8bbb-bbbbbbbbbbbb", {
  place: "Zagreb",
  publisher: "Ogledna naklada",
});
// An article without volume and pages: the spec of EFOS requires both, so the family writes it.
const PARTIAL = {
  id: "0000000b-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  type: "article",
  authors: [{ kind: "person", family: "Horvatinčić", given: "Iva" }],
  year: 2020,
  title: "Nepotpun članak",
  journal: "Ogledni časopis",
};

function work(): RichDocument {
  const document = structuredClone(cases.find((c) => c.name === "rad bez navoda")!.document);
  return { ...document, sources: [FULL, PARTIAL] } as RichDocument;
}

const input = (spec?: string) => ({
  body: JSON.stringify(work()),
  revision: 1,
  savedAt: "2026-12-01T10:00:00.000Z",
  labels: merlinHr.exportLabels,
  citations: styledCitations("apa", "all", spec),
});

// The entries of both ZIPs are stored, so the text stands in the file as it is.
function textOf(render: typeof renderWorkDocx | typeof renderWorkOdt, spec?: string): string {
  const file = render(input(spec));
  if (file.status !== "rendered") throw new Error(file.reason);
  return Buffer.from(file.bytes)
    .toString("utf8")
    .split(/<[^>]*>/u)
    .join("");
}

// The spec of EFOS abbreviates the given name, which the family writes whole.
const BY_SPEC = "Horvatinčić, I. (2021). Ogledna knjiga. Zagreb: Ogledna naklada.";

describe.each([
  ["Word", renderWorkDocx],
  ["ODT", renderWorkOdt],
] as const)("%s", (_, render) => {
  it("writes an entry by the faculty's spec and leaves the others to the family", () => {
    const plain = textOf(render);
    const faculty = textOf(render, "hr:efos");
    expect(plain).not.toContain(BY_SPEC);
    expect(faculty).toContain(BY_SPEC);
    const partial = /\(2020\)\.[^()]*Nepotpun članak[^()]*časopis[^()]{0,3}/u;
    expect(plain.match(partial)).not.toBeNull();
    expect(faculty.match(partial)?.[0]).toBe(plain.match(partial)?.[0]);
  });

  it("is the family's print for a spec this server does not hold", () => {
    expect(textOf(render, "hr:nema")).toBe(textOf(render));
  });
});

// MEDRI numbers its list "(1)", the Vancouver family "1."; the article lacks what MEDRI requires.
describe.each([
  ["Word", renderWorkDocx],
  ["ODT", renderWorkOdt],
] as const)("%s, a numbered list with the faculty's marker", (_, render) => {
  it("marks the entry the spec writes and the family's entry the same way", () => {
    const file = render({ ...input(), citations: styledCitations("vancouver", "all", "hr:medri") });
    if (file.status !== "rendered") throw new Error(file.reason);
    const text = Buffer.from(file.bytes)
      .toString("utf8")
      .split(/<[^>]*>/u)
      .join("");
    expect(text).toContain("(1) Horvatinčić");
    expect(text).toContain("(2) Horvatinčić");
    expect(text).not.toMatch(/[12]\. Horvatinčić/u);
  });
});
