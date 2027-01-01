// Export then import (rules of 12. 12., srv#1502): the ODT written by renderOdt is read back by
// readOdt with the same text, including the characters that break formats, and a work at the
// largest size the export accepts is refused or kept whole, never cut without a trace.
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../locales/index.ts";
import { IMPORT_READ_LIMITS } from "../../server/contracts/index.ts";
import { newNodeId, type CanonicalDocumentV4, type NodeId } from "../../server/domain/index.ts";
import {
  buildExportModel,
  renderOdt,
  renderWorkOdt,
  type ExportLabels,
} from "../../server/downloads/index.ts";
import { readOdt } from "../../server/import/odt/index.ts";

const LABELS: ExportLabels = {
  listing: "Ispis",
  codeRoles: { output: "Izlaz", before: "Prije", after: "Poslije" },
  codeLines: "redci",
  table: "Tablica",
  image: "Slika",
  source: "Izvor:",
  imageUnavailable: "Slika nije dostupna.",
  license: "Licencija:",
  music: { abc: "Notni zapis (ABC)", musicxml: "Notni zapis (MusicXML)" },
  citations: merlinHr.exportLabels.citations,
  literature: merlinHr.exportLabels.literature,
  boxes: {
    definition: "D",
    theorem: "T",
    lemma: "L",
    corollary: "K",
    example: "P",
    remark: "N",
    proof: "Dokaz",
  },
};
const id = (n: number): NodeId =>
  newNodeId(() => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`);
const t = (text: string, marks: unknown[] = []) => ({ type: "text" as const, text, marks });
const COVER = { institution: "", unit: "", workType: "", student: "", mentor: "" };

function exported(nodes: object[]): Uint8Array {
  const doc = { schemaVersion: 4, sources: [], nodes } as unknown as CanonicalDocumentV4;
  return renderOdt(buildExportModel(doc, LABELS, { kind: "legacy" }), COVER);
}
function imported(bytes: Uint8Array) {
  let n = 0;
  const result = readOdt(bytes, IMPORT_READ_LIMITS, () => {
    n += 1;
    return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
  });
  if (!result.ok) throw new Error(`refused: ${result.code}`);
  return result.content.nodes;
}
const textOf = (node: { readonly children?: readonly unknown[] }): string =>
  ((node.children ?? []) as readonly { readonly text?: string }[])
    .map((c) => c.text ?? "")
    .join("");

describe("renderOdt then readOdt", () => {
  it("keeps headings, text with marks and the characters { } \\ ~ < & and the word and", () => {
    const edge = "{ } \\ ~ < > & \" ' and ćčžšđ organizacija";
    const nodes = imported(
      exported([
        { type: "heading", id: id(1), level: 1, children: [t("Naslov & <jedan>")] },
        { type: "heading", id: id(2), level: 2, children: [t("Podnaslov")] },
        {
          type: "paragraph",
          id: id(3),
          children: [t(edge), t(" podebljano", ["bold"]), t(" kurziv", ["italic"])],
        },
      ]),
    );
    const heading = nodes.filter((n) => n.type === "heading");
    expect(heading.map((n) => [n.level, textOf(n)])).toEqual([
      [1, "1 Naslov & <jedan>"],
      [2, "1.1 Podnaslov"],
    ]);
    const paragraph = nodes.find((n) => textOf(n).includes("organizacija"))!;
    expect(textOf(paragraph)).toBe(`${edge} podebljano kurziv`);
    expect(JSON.stringify(paragraph)).toContain('"marks":["bold"]');
    expect(JSON.stringify(paragraph)).toContain('"marks":["italic"]');
  });

  // ED-POB-177-SRV: check the printed attribution through the actual ODT reader.
  it("reads back the v5 indirect citation with its via text and locator from ODT", () => {
    const cite = { type: "citation", sourceId: id(2) };
    const work = renderWorkOdt({
      body: JSON.stringify({
        schemaVersion: 5,
        nodes: [
          {
            type: "paragraph",
            id: id(1),
            children: [
              t("Vidi "),
              { ...cite, locator: "9", via: "Čović & Žić, 1973" },
              t(" i "),
              { ...cite, locator: "10" },
              t("."),
            ],
          },
        ],
        sources: [
          {
            id: id(2),
            type: "book",
            authors: [{ kind: "person", family: "Izmišljeni", given: "Ivo" }],
            year: 2020,
            title: "Izmišljena knjiga",
            place: "Zagreb",
            publisher: "Izmišljena naklada",
          },
        ],
      }),
      revision: 1,
      savedAt: "2026-12-22T10:00:00.000Z",
      labels: LABELS,
      citations: { kind: "styled", style: "fpzg" },
    });
    if (work.status !== "rendered") throw new Error(work.reason);
    expect(imported(work.bytes).map(textOf)).toContain(
      "Vidi (Čović & Žić, 1973, cit. prema Izmišljeni, 2020: 9) i (Izmišljeni, 2020: 10).",
    );
  });

  it("keeps a table and a list item as text, and the text beside a footnote", () => {
    const nodes = imported(
      exported([
        {
          type: "table",
          id: id(10),
          rows: [
            ["Grad", "Udio"],
            ["Izmišljeni", "12 %"],
          ],
          header: true,
          stripes: false,
          landscape: false,
          title: "Kompost",
        },
        {
          type: "paragraph",
          id: id(11),
          children: [t("Tekst"), { type: "footnote", text: "Izmišljena bilješka" }],
        },
        { type: "bulletItem", id: id(12), children: [t("točka")] },
      ]),
    );
    const all = nodes.map(textOf).join("|");
    // The reader leaves out notes on purpose (convert.ts), so the note itself is not read back.
    for (const part of ["Kompost", "Grad", "12 %", "Tekst", "točka"]) {
      expect(all).toContain(part);
    }
  });

  it("keeps every paragraph of a long work, none cut", () => {
    const count = 2_000;
    const nodes = imported(
      exported(
        Array.from({ length: count }, (_, i) => ({
          type: "paragraph",
          id: id(1000 + i),
          children: [t(`Odlomak broj ${i}`)],
        })),
      ),
    );
    const texts = nodes.map(textOf);
    expect(texts.filter((x) => x.startsWith("Odlomak broj ")).length).toBe(count);
    expect(texts).toContain(`Odlomak broj ${count - 1}`);
  });
});
