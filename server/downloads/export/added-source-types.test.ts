// ED-FAK-04-SRV (docs/contracts/document-schema-v5.md §2.12.1): the source types only v5 has are
// cited and listed in every style and every file, by one order of parts, since no style of ours
// has a rule for them. Values invented; a case has only its mark, never the names of the parties.
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { unzipStored } from "../../../test-support/portable-record/index.ts";
import { merlinHr } from "../../../locales/index.ts";
import {
  PRINTED_STYLE_IDS,
  printedReferences,
  validateVersionedDocument,
  type CanonicalDocumentV5,
} from "../../domain/index.ts";
import { renderWorkDocx } from "./work-docx.ts";
import { renderWorkOdt } from "./work-odt.ts";

const labels = merlinHr.exportLabels;
const words = labels.citations;
const { documentsV5 } = JSON.parse(
  readFileSync(new URL("../../domain/document/golden-vectors-v5.json", import.meta.url), "utf8"),
) as { documentsV5: { name: string; value: { sources: { id: string; title: string }[] } }[] };

/** Every added type, each cited once, from the golden vectors. */
function work(name: string): CanonicalDocumentV5 {
  const { value } = documentsV5.find((vector) => vector.name === name)!;
  const children = value.sources.flatMap(({ id }) => [
    { type: "text", text: "Tekst", marks: [] },
    { type: "citation", sourceId: id, locator: "7" },
  ]);
  const read = validateVersionedDocument({
    schemaVersion: 5,
    sources: value.sources,
    nodes: [{ type: "paragraph", id: "aaaaaaaa-aaaa-4aaa-8aaa-000000000001", children }],
  });
  if (!read.ok) throw new Error(JSON.stringify(read.errors));
  return read.doc as CanonicalDocumentV5;
}
const FULL = "v5-added-source-types-every-field";
const BARE = "v5-added-source-types-title-only";

describe("the added source types in print", () => {
  it.each(PRINTED_STYLE_IDS)(
    "%s: every one is cited and listed, none as a lost source",
    (style) => {
      for (const [name, incomplete] of [
        [FULL, 0],
        [BARE, 4],
      ] as const) {
        const doc = work(name);
        const { citations, entries } = printedReferences(doc, style, words);
        expect(citations).toHaveLength(11);
        expect(entries).toHaveLength(11);
        for (const text of [...citations.map((one) => one.text), ...entries]) {
          expect(text).not.toContain(words.missingSource);
          expect(text).not.toMatch(/undefined|null|\(\)|, ,|\.\./u);
        }
        expect(entries.filter((entry) => entry.includes(words.incomplete))).toHaveLength(
          incomplete,
        );
        for (const { title } of doc.sources) {
          expect(entries.filter((entry) => entry.includes(title!)).length, title).toBeGreaterThan(
            0,
          );
        }
      }
    },
  );

  it("the parts follow one order, with the date and the person as the style writes them", () => {
    const fpzg = printedReferences(work(FULL), "fpzg", words);
    expect(fpzg.citations.map(({ text }) => text)).toEqual([
      "(Alfa, 2021: 7)",
      "(Zakon o primjerima: 7)",
      "(Odluka o primjeru: 7)",
      "(Zapisnik: 7)",
      "(PRIM 1:2020: 7)",
      "(Naprava: 7)",
      "(Podaci: 7)",
      "(Program: 7)",
      "(Beta: 7)",
      "(Slika: 7)",
      "(Film: 7)",
    ]);
    expect(fpzg.entries).toEqual([
      "Alfa, Ana (2021) Izmišljeni rad. diplomski rad, Sveučilište Primjer, Zagreb. https://primjer.invalid/rad (pristupljeno 2. 1. 2026.)",
      "Beta, Bruno. Razgovor o primjeru. razgovor, Iva Gama, 4. 3. 2021.",
      "Film. film, Primjer, 90 min.",
      "Naprava. PR 1, Ured Primjer.",
      "Norma. PRIM 1:2020, Primjer.",
      "Odluka o primjeru. Sud Primjer, Primjer-1/2020, 29. 2. 2020., ECLI:HR:PRIM:2020:1.",
      "Podaci. Repozitorij, 2.",
      "Program. Primjer, 1.0.",
      "Slika. ulje na platnu, Muzej Primjer.",
      "Zakon o primjerima. Primjer novine 12/2020, CELEX 32016R0679, /eli/primjer/2020/12. https://primjer.invalid/zakon",
      "Zapisnik. Arhiv Primjer, Fond 1, kut. 2.",
    ]);
    const ieee = printedReferences(work(FULL), "ieee", words).entries;
    expect([ieee[0], ieee[2], ieee[8]]).toEqual([
      '[1] A. Alfa, "Izmišljeni rad," diplomski rad, Sveučilište Primjer, Zagreb, 2021. [Online]. Available: https://primjer.invalid/rad. Accessed: Jan. 2, 2026.',
      '[3] "Odluka o primjeru," Sud Primjer, Primjer-1/2020, Feb. 29, 2020, ECLI:HR:PRIM:2020:1.',
      '[9] B. Beta, "Razgovor o primjeru," razgovor, I. Gama, Mar. 4, 2021.',
    ]);
  });

  it.each([
    ["styled", { kind: "styled", style: "fpzg" }],
    ["legacy", { kind: "legacy" }],
  ] as const)("Word and ODT, %s citations: the entries have the details", (_, citations) => {
    const input = {
      body: JSON.stringify(work(FULL)),
      revision: 1,
      savedAt: "2026-12-01T10:00:00.000Z",
      labels,
      citations,
    };
    for (const [result, part] of [
      [renderWorkDocx(input), "word/document.xml"],
      [renderWorkOdt(input), "content.xml"],
    ] as const) {
      if (result.status !== "rendered") throw new Error(result.reason);
      const xml = Buffer.from(unzipStored(result.bytes).get(part)!).toString("utf8");
      const text = xml
        .split("<")
        .map((piece) => piece.slice(piece.indexOf(">") + 1))
        .join("");
      expect(text).toContain("diplomski rad, Sveučilište Primjer, Zagreb");
      expect(text).toContain("Primjer-1/2020");
      expect(text).toContain("razgovor");
      expect(text).not.toContain(words.incomplete);
      expect(text).not.toContain(words.missingSource);
    }
  });
});
