// ED-POB-114-SRV, ED-POB-116-SRV: the colour, marker, small capitals and letter spacing Ductura
// writes into a DOCX come back on a new import. The works are made up and built in memory.
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../locales/index.ts";
import { IMPORT_READ_LIMITS } from "../../server/contracts/index.ts";
import {
  DOCUMENT_COLORS,
  DOCUMENT_COLOR_HEX,
  validateDocumentV5,
} from "../../server/domain/index.ts";
import {
  A4_PAGE,
  buildExportModel,
  renderDocx,
  type ExportLabels,
} from "../../server/downloads/index.ts";
import { readDocxV4 } from "../../server/import/index.ts";

const LABELS: ExportLabels = {
  listing: "Ispis",
  table: "Tablica",
  image: "Slika",
  source: "Izvor:",
  imageUnavailable: "Slika nije dostupna.",
  codeRoles: { output: "Izlaz", before: "Prije", after: "Poslije" },
  codeLines: merlinHr.exportLabels.codeLines,
  license: merlinHr.exportLabels.license,
  music: merlinHr.exportLabels.music,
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
const COVER = {
  institution: "Izmišljeno sveučilište",
  unit: "Izmišljeni fakultet",
  workType: "Seminarski rad",
  student: "Demo Student",
  mentor: "Demo Mentor",
};
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const t = (text: string, ...marks: unknown[]) => ({ type: "text", text, marks });
const paragraph = (n: number, children: unknown[], layout: object = {}) => ({
  type: "paragraph",
  id: id(n),
  children,
  ...layout,
});

function without(node: object): Record<string, unknown> {
  const rest: Record<string, unknown> = { ...node };
  delete rest["id"];
  return rest;
}

/** The nodes of a new import of the exported work, without ids and the `imported` mark. */
function imported(nodes: unknown[], lists = true) {
  const work = { schemaVersion: 5, sources: [], nodes };
  const model = buildExportModel(
    work as unknown as Parameters<typeof buildExportModel>[0],
    LABELS,
    { kind: "legacy" },
  );
  const bytes = renderDocx(model, COVER, A4_PAGE);
  const result = readDocxV4(bytes, IMPORT_READ_LIMITS, undefined, undefined, false, lists, !lists);
  if (!result.ok) throw new Error(result.code);
  return {
    omitted: result.formattingOmitted,
    nodes: (result.content.nodes as { children?: { text?: string; marks?: string[] }[] }[]).map(
      (node) => {
        return JSON.parse(
          JSON.stringify(without(node), (key, value: unknown) =>
            key === "marks" ? (value as string[]).filter((m) => m !== "imported") : value,
          ),
        ) as Record<string, unknown>;
      },
    ),
  };
}
const last = (result: ReturnType<typeof imported>, count: number) => result.nodes.slice(-count);

describe("export, then import: the look of the text in document v5", () => {
  const color = { type: "textColor", color: "blue" };
  const spacing = { type: "letterSpacing", twips: 20 };
  const marker = { type: "highlight", color: "#f9f4c8" };
  const nodes = [
    paragraph(1, [
      t("mala ", "smallCaps"),
      t("boja ", color),
      t("razmak ", spacing),
      t("usko ", { type: "letterSpacing", twips: -40 }),
      t("marker ", marker),
      t("sve", "bold", "strike", "smallCaps", "sup", color, spacing, marker),
      t(" obično"),
    ]),
    paragraph(2, [
      ...DOCUMENT_COLORS.map((name) => t(name, { type: "textColor", color: name })),
      ...DOCUMENT_COLORS.map((name) =>
        t(name, { type: "highlight", color: DOCUMENT_COLOR_HEX[name].fill }),
      ),
    ]),
  ];
  const expected = nodes.map((node) => without(node));

  it("keeps small capitals, colour, letter spacing and marker, and counts none of them", () => {
    const first = imported(nodes);
    expect(last(first, 2)).toEqual(expected);
    const kinds = first.omitted.map(({ kind }) => kind);
    for (const kind of ["caps", "color", "highlight"]) expect(kinds).not.toContain(kind);
    const again = last(first, 2).map((node, i) => ({ ...node, id: id(i + 1) }));
    expect(last(imported(again), 2)).toEqual(expected);
  });

  it("leaves the document v4 routes as they were", () => {
    const read = JSON.stringify(imported(nodes, false).nodes);
    expect(read).not.toMatch(/smallCaps|textColor|letterSpacing|highlight/u);
  });

  it("gives a document the domain accepts", () => {
    const work = { schemaVersion: 5, sources: [], nodes };
    const model = buildExportModel(
      work as unknown as Parameters<typeof buildExportModel>[0],
      LABELS,
      { kind: "legacy" },
    );
    const bytes = renderDocx(model, COVER, A4_PAGE);
    const result = readDocxV4(bytes, IMPORT_READ_LIMITS, undefined, undefined, false, true);
    if (!result.ok) throw new Error(result.code);
    expect(validateDocumentV5(result.content)).toMatchObject({ ok: true });
  });
});
