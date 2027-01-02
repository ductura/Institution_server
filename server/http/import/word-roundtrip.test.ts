// WORD-KRUG: what Ductura writes into a DOCX comes back on a new import into document v5. The
// works are invented and the packages are built in memory.
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import { IMPORT_READ_LIMITS } from "../../contracts/index.ts";
import {
  A4_PAGE,
  buildExportModel,
  renderDocx,
  renderOdt,
  renderWorkDocx,
  styledCitations,
  type ExportLabels,
} from "../../downloads/index.ts";
import { prepareOdtImportV5, readDocxV4 } from "../../import/index.ts";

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
const COVER = {
  institution: "Izmišljeno sveučilište",
  unit: "Izmišljeni fakultet",
  workType: "Seminarski rad",
  student: "Demo Student",
  mentor: "Demo Mentor",
};
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const t = (text: string, ...marks: string[]) => ({ type: "text", text, marks });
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

function modelOf(nodes: unknown[]) {
  const work = { schemaVersion: 5, sources: [], nodes };
  return buildExportModel(work as unknown as Parameters<typeof buildExportModel>[0], LABELS, {
    kind: "legacy",
  });
}

/** The nodes of a new import of the exported work, without ids and the `imported` mark. */
function imported(nodes: unknown[], lists = true, lines = false) {
  const bytes = renderDocx(modelOf(nodes), COVER, A4_PAGE);
  const result = readDocxV4(
    bytes,
    IMPORT_READ_LIMITS,
    undefined,
    undefined,
    false,
    lists,
    !lists,
    undefined,
    undefined,
    lines,
  );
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
type WorkComment = NonNullable<Parameters<typeof renderWorkDocx>[0]["comments"]>["list"][number];
const last = (result: ReturnType<typeof imported>, count: number) => result.nodes.slice(-count);

describe("export, then import: a body paragraph of document v5", () => {
  const nodes = [
    paragraph(1, [t("Obostrano s uvlakom")], { align: "justify", indent: 2 }),
    paragraph(2, [t("Sredina")], { align: "center" }),
    paragraph(3, [t("Desno")], { align: "right" }),
    paragraph(4, [t("Lijevo")], { align: "left", indent: 5 }),
    paragraph(5, [
      t("cijena "),
      t("precrtana", "strike"),
      t(" x"),
      t("2", "sup"),
      t(" H"),
      t("2", "sub"),
      t("O "),
      t("oboje", "bold", "underline", "strike"),
    ]),
  ];
  const expected = nodes.map((node) => without(node));

  it("keeps alignment, indent, strikethrough, superscript and subscript", () => {
    expect(last(imported(nodes), nodes.length)).toEqual(expected);
  });

  it("gives the same nodes after a second round", () => {
    const first = last(imported(nodes), nodes.length);
    const again = first.map((node, i) => ({ ...node, id: id(i + 1) }));
    expect(last(imported(again), nodes.length)).toEqual(expected);
  });

  it("leaves the document v4 routes as they were", () => {
    const read = last(imported(nodes, false), nodes.length);
    expect(read.every((node) => !("align" in node) && !("indent" in node))).toBe(true);
    expect(JSON.stringify(read)).not.toMatch(/strike|"sup"|"sub"/u);
  });

  it("does not count as left out what it keeps", () => {
    const kinds = imported(nodes).omitted.map(({ kind }) => kind);
    for (const kind of ["indent", "strikethrough", "superscript", "subscript"]) {
      expect(kinds).not.toContain(kind);
    }
  });
});

describe("export, then import: a numbered heading of document v5", () => {
  const heading = (n: number, level: number, text: string) => ({
    type: "heading",
    id: id(n),
    level,
    children: [t(text)],
  });
  const nodes = [
    heading(1, 1, "Uvod"),
    paragraph(2, [t("Tekst.")]),
    heading(3, 2, "1984. kao godina"),
  ];
  const expected = nodes.map((node) => without(node));

  it("does not type the number the export added into the title", () => {
    expect(last(imported(nodes), nodes.length)).toEqual(expected);
    expect(last(imported(nodes, false), nodes.length)).toEqual(expected);
  });

  it("does not type the number when a chapter field points at the heading", () => {
    const withField = [
      heading(1, 1, "Uvod"),
      paragraph(2, [t("Poglavlje "), { type: "field", field: "chapter" }]),
    ];
    const [first] = last(imported(withField), withField.length);
    expect(first).toEqual(without(heading(1, 1, "Uvod")));
  });

  it("gives the same nodes after a second round", () => {
    const first = last(imported(nodes), nodes.length);
    const again = first.map((node, i) => ({ ...node, id: id(i + 1) }));
    expect(last(imported(again), nodes.length)).toEqual(expected);
  });
});

// ED-POB-113-SRV and ED-POB-118-SRV (DOCX): the line under a text and the layout of a block
// come back as they were written.
describe("export, then import: underline style and block layout of document v5", () => {
  const underlined = (text: string, style: string, color?: string) => ({
    type: "text",
    text,
    marks: [{ type: "underlineStyle", style, ...(color === undefined ? {} : { color }) }],
  });
  const layout = {
    spaceBefore: 120,
    spaceAfter: 240,
    lineSpacing: 200,
    firstLineIndent: 567,
    keepWithNext: true,
    keepTogether: true,
    widowControl: false,
    border: { sides: ["top", "bottom"], style: "double", width: 12, color: "blue" },
    shading: "yellow",
  };
  const nodes = [
    paragraph(1, [
      underlined("jedna", "double"),
      t(" dvije "),
      underlined("valovita", "wavy", "blue"),
      t(" "),
      underlined("crtkana", "dashed"),
      underlined(" plava", "single", "blue"),
      t(" obična", "underline"),
    ]),
    paragraph(2, [t("Razmaci i obrub")], { align: "justify", layout }),
    {
      type: "heading",
      id: id(3),
      level: 2,
      children: [t("Naslov s razmakom")],
      layout: { spaceBefore: 360, pageBreakBefore: true },
    },
    { type: "quote", id: id(4), children: [t("Navod.")], layout: { lineSpacing: 100 } },
    { type: "bulletItem", id: id(5), children: [t("Stavka")], layout: { spaceAfter: 60 } },
  ];
  const expected = nodes.map((node) => without(node));

  it("keeps them", () => {
    expect(last(imported(nodes), nodes.length)).toEqual(expected);
  });

  it("gives the same nodes after a second round", () => {
    const first = last(imported(nodes), nodes.length);
    const again = first.map((node, i) => ({ ...node, id: id(i + 1) }));
    expect(last(imported(again), nodes.length)).toEqual(expected);
  });

  it("does not count as left out what it keeps", () => {
    const kinds = imported(nodes).omitted.map(({ kind }) => kind);
    // `pageBreak` stays: it is the break the export writes after the cover.
    for (const kind of ["underline", "underlineStyle", "indent"]) {
      expect(kinds).not.toContain(kind);
    }
  });
});

describe("export with comments, then import (ED-POB-58-SRV, ED-POB-36-SRV)", () => {
  it("gives each open comment back at its place, without its replies and the resolved ones", () => {
    const text = "Prva tvrdnja i druga tvrdnja.";
    const at = text.indexOf("druga tvrdnja");
    const one = (n: number, more: Partial<WorkComment>): WorkComment => ({
      threadId: id(n),
      commentId: id(n + 1),
      position: 1,
      authorRole: "teacher",
      body: "Navedi izvor.",
      resolved: false,
      createdWindow: "2026-12-01T10:00:00.000Z",
      anchors: [
        {
          nodeId: id(2) as never,
          quote: "druga tvrdnja",
          prefix: text.slice(0, at),
          suffix: ".",
          startHint: at,
          endHint: at + "druga tvrdnja".length,
        },
      ],
      node: null,
      suggestion: null,
      ...more,
    });
    const docx = renderWorkDocx({
      body: JSON.stringify({
        schemaVersion: 5,
        sources: [],
        nodes: [paragraph(1, [t("Uvod.")]), paragraph(2, [t(text)])],
      }),
      revision: 1,
      savedAt: "2026-12-01T10:00:00.000Z",
      labels: merlinHr.exportLabels,
      citations: styledCitations("fpzg", undefined),
      comments: {
        list: [
          one(10, {}),
          one(10, { commentId: id(12), position: 2, authorRole: "student", body: "Dodat ću." }),
          one(20, { body: "Riješeno.", resolved: true }),
        ],
        labels: merlinHr.exportComments,
      },
    });
    if (docx.status !== "rendered") throw new Error(docx.reason);
    const read = readDocxV4(docx.bytes, IMPORT_READ_LIMITS, undefined, undefined, false, true);
    if (!read.ok) throw new Error(read.code);
    expect(read.comments).toEqual({
      comments: [
        {
          nodeId: read.content.nodes.at(-1)!.id,
          quote: "druga tvrdnja",
          text: "Navedi izvor.",
          shortened: false,
        },
      ],
      unread: [
        { reason: "reply", count: 1 },
        { reason: "resolved", count: 1 },
      ],
    });
  });
});

it("ED-POB-101-SRV: an ODT round trip keeps consecutive and trailing breaks in one paragraph", () => {
  const br = { type: "hardBreak" };
  const nodes = [paragraph(1, [t("Prvi", "bold"), br, br, t("Treći"), br])];
  const result = prepareOdtImportV5({
    bytes: renderOdt(modelOf(nodes), COVER),
    documentId: id(2),
    fileName: "primjer.odt",
    limits: IMPORT_READ_LIMITS,
  });
  if (!result.ok) throw new Error(result.code);
  expect(result.preview.content.nodes.at(-1)).toMatchObject({
    type: "paragraph",
    children: [t("Prvi", "bold", "imported"), br, br, t("Treći", "imported"), br],
  });
});

it("export, then import: line breaks, tabs, tab stops and a horizontal rule stay", () => {
  const tabStops = [
    { align: "center", position: 4536 },
    { align: "decimal", leader: "dashes", position: 6000 },
    { align: "right", leader: "dots", position: 9072 },
  ];
  const nodes = [
    paragraph(1, [t("Uvod\t3"), { type: "hardBreak" }, t("Zaključak\t9")], {
      layout: { tabStops },
    }),
    { type: "horizontalRule", id: id(2) },
    paragraph(3, [t("Kraj")]),
  ];
  const read = imported(nodes, true, true);
  expect(last(read, 3)).toEqual(nodes.map(without));
  // Only the page break after the cover is left out.
  expect(read.omitted).toEqual([{ kind: "pageBreak", count: 1 }]);
});
