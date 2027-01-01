// The same work downloaded as Word and as PDF: both routes must write the citations and the
// literature alike, in the in-text system (APA) and in the footnote one.
import { expect, it, vi } from "vitest";

import type { WorkExportFormat, WorkExportReader } from "../../database/index.ts";
import { createDatabases, createLayers, startServer } from "../index.ts";
import { createWorkExportRoute } from "../work-export/index.ts";
import { createWorkPdfRoute } from "./index.ts";
import type { PdfSource } from "./read-source.ts";

const ASSIGNMENT = "00000000-0000-4000-8000-0000000000a1";
const SOURCE = "0000000a-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TOKEN = "A".repeat(43);
const BODY = JSON.stringify({
  schemaVersion: 4,
  sources: [
    {
      id: SOURCE,
      type: "book",
      authors: [{ kind: "person", family: "Izmišljeni", given: "Ivo" }],
      year: 2021,
      title: "Ogledna knjiga",
      place: "Zagreb",
      publisher: "Ogledna naklada",
    },
  ],
  nodes: [
    {
      type: "paragraph",
      id: "00000000-0000-4000-8000-000000000001",
      children: [
        { type: "text", text: "Izmišljeni tekst ", marks: [] },
        { type: "citation", sourceId: SOURCE, locator: "7" },
      ],
    },
  ],
});

/** The words of one part of the package, paragraph by paragraph; the parts are stored as they are. */
function paragraphsOf(docx: Buffer, root: "w:body" | "w:footnotes"): string[] {
  const text = docx.toString("utf8");
  const part = text.slice(text.indexOf(`<${root}`), text.indexOf(`</${root}>`));
  return part
    .split("</w:p>")
    .map((p) => [...p.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/gu)].map((m) => m[1]).join(""))
    .filter((line) => line !== "");
}
/** The paragraphs from the heading of the literature on; the cover of each route is its own. */
const textAndLiterature = (docx: Buffer): string[] => {
  const lines = paragraphsOf(docx, "w:body");
  return lines.slice(lines.findIndex((line) => line.startsWith("Izmišljeni tekst")));
};

it.each([
  { style: "apa", spec: "hr:efos", entry: "Izmišljeni, I. (2021)" },
  { style: "fusnote", spec: "hr:pravo", entry: "Izmišljeni, I., Ogledna knjiga" },
] as const)("writes Word and PDF alike by $spec", async ({ style, spec, entry }) => {
  const format: WorkExportFormat = {
    faculty: null,
    citationStyle: style,
    citationSpec: spec,
    workCitationStyle: { id: spec, family: style, confirmed: true },
    fields: { title: "Demo", mentor: null },
    printVersion: 3,
  };
  const read: WorkExportReader = async () => ({
    status: "found",
    body: BODY,
    revision: 1,
    savedAt: "2026-12-01T10:00:00.000Z",
    kind: "saved",
  });
  const readPdf = async (): Promise<PdfSource> => ({
    status: "found",
    kind: "saved",
    body: BODY,
    title: "Demo",
    institution: "demo",
    student: "Demo Student",
    ...format,
  });
  const convert = vi.fn(async (_docx: Buffer) => Buffer.from("%PDF-1.7\n%%EOF"));
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://demo.invalid" }),
    routes: [
      createWorkExportRoute(read, async () => async () => format),
      createWorkPdfRoute(readPdf, convert),
    ],
  });
  const origin = `http://127.0.0.1:${running.port}/api/v1`;
  const headers = { cookie: `__Host-ductus_session=${TOKEN}` };
  try {
    const word = await fetch(`${origin}/works/demo-work/export?format=docx`, { headers });
    expect(word.status).toBe(200);
    const pdf = await fetch(`${origin}/assignments/${ASSIGNMENT}/works/demo-work/export/pdf`, {
      headers,
    });
    expect(pdf.status).toBe(200);
    const fromWord = Buffer.from(await word.arrayBuffer());
    const fromPdf = convert.mock.lastCall![0];
    const lines = textAndLiterature(fromWord);
    expect(lines.join("\n")).toContain(entry);
    expect(textAndLiterature(fromPdf)).toEqual(lines);
    const notes = paragraphsOf(fromWord, "w:footnotes");
    expect(notes.length > 0).toBe(style === "fusnote");
    expect(paragraphsOf(fromPdf, "w:footnotes")).toEqual(notes);
  } finally {
    await running.close();
  }
});
