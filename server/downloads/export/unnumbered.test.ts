import { describe, expect, it } from "vitest";
import { merlinHr } from "../../../locales/index.ts";
import { validateRichDocument } from "../../domain/index.ts";
import { pageSetupOf } from "./faculty-page.ts";
import { buildExportModel, renderDocx, renderOdt, type ExportCover } from "./index.ts";
import { renderWorkText } from "./work-text.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const text = (value: string) => ({ type: "text", text: value, marks: [] });
const heading = (n: number, level: number, title: string, extra: object = {}) => ({
  type: "heading",
  id: id(n),
  level,
  children: [text(title)],
  ...extra,
});
const reference = (targetId: string) => ({ type: "crossReference", targetId });

const source = {
  schemaVersion: 5,
  sources: [],
  nodes: [
    heading(1, 1, "Sadržaj", { unnumbered: true }),
    heading(2, 1, "Uvod"),
    heading(3, 1, "Zahvala", { unnumbered: true }),
    heading(4, 2, "Obitelj"),
    heading(5, 1, "Rezultati"),
    heading(6, 2, "Mjerenja"),
    { type: "paragraph", id: id(7), children: [reference(id(3)), reference(id(4))] },
  ],
};

const work = () => {
  const outcome = validateRichDocument(source, 5);
  if (!outcome.ok || outcome.doc.schemaVersion !== 5) throw new Error(JSON.stringify(outcome));
  return buildExportModel(outcome.doc, merlinHr.exportLabels, { kind: "legacy" });
};

const cover: ExportCover = {
  institution: "Izmišljeno sveučilište",
  unit: "Izmišljeni fakultet",
  workType: "Seminarski rad",
  student: "Student Proba",
  mentor: "Mentor Proba",
  place: "Grad",
  date: "siječanj 2027.",
};

/** The text of each paragraph, fields and tags left out. */
const lines = (xml: string) =>
  (xml.match(/<w:p>.*?<\/w:p>/gsu) ?? []).map((p) =>
    (p.match(/<w:t(?: [^>]*)?>[^<]*<\/w:t>/gu) ?? [])
      .map((run) => run.slice(run.indexOf(">") + 1, -"</w:t>".length))
      .join(""),
  );

describe("chapters without a number (ED-POB-48)", () => {
  it("numbers neither the chapter nor its subheadings, and counts on without them", () => {
    const blocks = work().blocks.flatMap((b) => (b.kind === "heading" ? [b.number] : []));
    expect(blocks).toEqual(["", "1", "", "", "2", "2.1"]);
  });

  it("keeps them without a number in the Word contents and the body", () => {
    const docx = renderDocx(work(), cover, pageSetupOf(null, "preview"));
    const xml = Buffer.from(docx).toString("utf8");
    expect(xml).toContain("TOC \\u \\h");
    const written = lines(xml);
    // Once in the contents and once as the heading itself.
    for (const title of ["Zahvala", "Obitelj"]) {
      expect(written.filter((line) => line === title)).toHaveLength(2);
    }
    expect(written.filter((line) => line.includes("2.1 Mjerenja"))).toHaveLength(2);
    expect(written.join("|")).not.toMatch(/\d\.? ?(Zahvala|Obitelj)/u);
    // A reference to a heading without a number names it by its title.
    expect(written).toContain("ZahvalaObitelj");
  });

  it("writes no number in ODT and in the saved text", () => {
    const odt = Buffer.from(renderOdt(work(), cover)).toString("utf8");
    expect(odt).not.toMatch(/>\d[\d.]* <[^>]*>?(Zahvala|Obitelj)/u);
    const saved = renderWorkText(JSON.stringify(source), merlinHr.exportLabels, merlinHr.savedText);
    const out = Buffer.from(saved.bytes).toString("utf8");
    expect(out).toMatch(/^Zahvala$/mu);
    expect(out).toMatch(/^Obitelj$/mu);
    expect(out).toMatch(/^2\.1 Mjerenja$/mu);
  });

  it.each([
    [2, { unnumbered: true }],
    [1, { unnumbered: false }],
    [1, { unnumbered: null }],
    [1, { unnumbered: true, appendix: true }],
  ])("refuses it on level %i with %j", (level, extra) => {
    const outcome = validateRichDocument(
      { schemaVersion: 5, sources: [], nodes: [heading(1, level, "Zahvala", extra)] },
      5,
    );
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.errors.map((e) => e.code)).toContain("HEADING_UNNUMBERED_INVALID");
    }
  });
});
