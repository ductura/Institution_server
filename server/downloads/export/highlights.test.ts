// ED-POB-115: the Word and the PDF with or without the colors of the marker. Every value is invented.
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../locales/index.ts";
import type { RichDocument } from "../../domain/index.ts";
import { createSnapshotPdf, freezePdfSource } from "./pdf/index.ts";
import { highlightsOf, styledCitations } from "./uncited.ts";
import { renderWorkDocx } from "./work-docx.ts";

const labels = merlinHr.exportLabels;
const marked = { type: "highlight", color: "#ffee00" };
const line = (marks: unknown[]) => ({
  schemaVersion: 5,
  sources: [],
  nodes: [
    {
      type: "paragraph",
      id: "00000000-0000-4000-8000-000000000001",
      children: [{ type: "text", text: "Izmišljena istaknuta rečenica.", marks }],
    },
  ],
});
const body = (marks: unknown[]) => JSON.stringify(line(marks));

function word(marks: unknown[], highlights?: "none") {
  const docx = renderWorkDocx({
    body: body(marks),
    revision: 1,
    savedAt: "2026-12-01T10:00:00.000Z",
    labels,
    citations: styledCitations("fpzg", undefined),
    ...(highlights && { highlights }),
  });
  if (docx.status !== "rendered") throw new Error(docx.reason);
  return { text: Buffer.from(docx.bytes).toString("utf8"), sha256: docx.snapshotSha256 };
}

const fill = 'w:fill="ffee00"';

describe("ED-POB-115: the marker colors of an export", () => {
  it("prints the color by default", () => {
    expect(word([marked]).text).toContain(fill);
  });

  it("leaves out only the color: the text and the other marks stay", () => {
    const without = word(["bold", marked], "none");
    expect(without.text).not.toContain(fill);
    expect(without.text).toBe(word(["bold"]).text);
    expect(without.sha256).not.toBe(word(["bold", marked]).sha256);
  });

  it("changes neither the bytes nor the hash of a text without marker colors", () => {
    expect(word(["bold"], "none")).toEqual(word(["bold"]));
  });

  it("gives the PDF the same Word file as the Word export", async () => {
    const source = {
      body: body([marked]),
      kind: "saved" as const,
      cover: { institution: "", unit: "", workType: "", student: "", mentor: "" },
      expiresAt: "2026-12-02T10:00:00.000Z",
      citations: styledCitations("fpzg", undefined),
    };
    const convert = () => Promise.resolve(Buffer.from("%PDF-izmisljeni"));
    const docxOf = async (highlights?: "none") => {
      const snapshot = await freezePdfSource({ ...source, ...(highlights && { highlights }) });
      const pdf = await createSnapshotPdf(snapshot!, labels, convert);
      return pdf.docx.toString("utf8");
    };
    expect(await docxOf()).toContain(fill);
    expect(await docxOf("none")).not.toContain(fill);
  });

  it("reads the query: keep, none or nothing", () => {
    const read = (query: string) => highlightsOf(new URLSearchParams(query));
    expect([read(""), read("highlights=keep"), read("highlights=none")]).toEqual([
      undefined,
      undefined,
      "none",
    ]);
    for (const bad of ["highlights=", "highlights=no", "highlights=none&highlights=none"])
      expect(read(bad), bad).toBe("invalid");
  });
});
