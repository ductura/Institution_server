import { extractText, getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";
import { merlinHr } from "../../../locales/index.ts";
import { validateRichDocument } from "../../domain/index.ts";
import { appendixNumberer, captionCounter } from "./appendix.ts";
import { seqField } from "./docx-fields.ts";
import { buildExportModel } from "./model.ts";
import { renderWorkText } from "./work-text.ts";
import { renderWorkPdf } from "../merlin/files/render.ts";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const heading = (n: number, level: number, text: string, extra: object = {}) => ({
  type: "heading",
  id: id(n),
  level,
  children: [{ type: "text", text, marks: [] }],
  ...extra,
});
const document = (nodes: object[]) => ({ schemaVersion: 5, nodes, sources: [] });

describe("appendix chapters", () => {
  it("letters the appendices and numbers the headings below them", () => {
    const number = appendixNumberer("Prilog");
    expect(number(1, false)).toBeUndefined();
    expect(number(2, false)).toBeUndefined();
    expect(number(1, true)).toBe("Prilog A");
    expect(number(2, false)).toBe("A.1");
    expect(number(3, false)).toBe("A.1.1");
    expect(number(2, false)).toBe("A.2");
    expect(number(1, true)).toBe("Prilog B");
    expect(number(2, false)).toBe("B.1");
    expect(number(1, false)).toBeUndefined();
    for (let i = 3; i < 27; i += 1) number(1, true);
    expect(number(1, true)).toBe("Prilog AA");
  });

  it("writes Prilog A and does not count it among the chapters", () => {
    const outcome = validateRichDocument(
      document([
        heading(1, 1, "Uvod"),
        heading(2, 1, "Upitnik", { appendix: true }),
        heading(3, 2, "Pitanja"),
        heading(4, 1, "Zaključak"),
      ]),
      5,
    );
    expect(outcome).toMatchObject({ ok: true });
    if (!outcome.ok || outcome.doc.schemaVersion !== 5) return;
    const model = buildExportModel(outcome.doc, merlinHr.exportLabels, { kind: "legacy" });
    expect(model.blocks.map((b) => (b.kind === "heading" ? b.number : ""))).toEqual([
      "1",
      "Prilog A",
      "A.1",
      "2",
    ]);
  });

  it.each([
    [2, true],
    [1, false],
    [1, "da"],
    [1, null],
  ])("refuses appendix on level %i with %s", (level, appendix) => {
    const outcome = validateRichDocument(document([heading(1, level, "Prilog", { appendix })]), 5);
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.errors.map((e) => e.code)).toContain("HEADING_APPENDIX_INVALID");
    }
  });
});

describe("appendix chapters in the written files", () => {
  const work = () => {
    const outcome = validateRichDocument(
      {
        schemaVersion: 5,
        sources: [{ id: id(9), type: "book", title: "Knjiga", year: 2020 }],
        nodes: [
          heading(1, 1, "Uvod"),
          {
            type: "paragraph",
            id: id(2),
            children: [{ type: "citation", sourceId: id(9) }],
          },
          heading(3, 1, "Upitnik", { appendix: true }),
        ],
      },
      5,
    );
    if (!outcome.ok || outcome.doc.schemaVersion !== 5) throw new Error(JSON.stringify(outcome));
    return outcome.doc;
  };

  it("puts the literature before the first appendix", () => {
    const model = buildExportModel(work(), merlinHr.exportLabels, { kind: "legacy" });
    const texts = model.blocks.map((b) => ("runs" in b ? b.runs.map((r) => r.text).join("") : ""));
    expect(texts.indexOf("Upitnik")).toBe(texts.length - 1);
    expect(texts.findIndex((t) => t.includes("Knjiga"))).toBeGreaterThan(0);
  });

  it("numbers the captions of an appendix by its letter, and goes on in the work after it", () => {
    const captions = captionCounter();
    const at = (appendix?: string) => {
      captions.heading(1, appendix);
      const { text, restart } = captions.next("table");
      return [text, restart];
    };
    expect([at(), at("Prilog A"), at("Prilog A"), at("Prilog B"), at()]).toEqual([
      ["1", false],
      ["A1", true],
      ["A2", false],
      ["B1", true],
      ["2", true],
    ]);
  });

  it("writes the same numbers in the captions, the references and the Word fields", () => {
    const code = (n: number) => ({
      type: "codeBlock",
      id: id(n),
      children: [{ type: "text", text: "x", marks: [] }],
    });
    const outcome = validateRichDocument(
      document([
        heading(1, 1, "Uvod"),
        code(2),
        heading(3, 1, "Prilozi", { appendix: true }),
        code(4),
        { type: "paragraph", id: id(5), children: [{ type: "crossReference", targetId: id(4) }] },
      ]),
      5,
    );
    expect(outcome).toMatchObject({ ok: true });
    if (!outcome.ok || outcome.doc.schemaVersion !== 5) return;
    const model = buildExportModel(outcome.doc, merlinHr.exportLabels, { kind: "legacy" });
    const label = merlinHr.exportLabels.listing;
    const captions = model.blocks.flatMap((b) => (b.kind === "code" ? [b] : []));
    expect(captions.map((b) => b.caption)).toEqual([`${label} 1.`, `${label} A1.`]);
    const last = model.blocks.at(-1);
    expect(last?.kind === "paragraph" && last.runs[0]?.text).toBe(`${label} A1`);
    expect(seqField(captions[0]!.seq!)).not.toContain("\\r");
    expect(seqField(captions[1]!.seq!)).toMatch(/>A<\/w:t>.*SEQ \S+ \\\* ARABIC \\r 1/u);
  });

  it("writes a formula of an appendix as its reference says it, in the text and in the PDF", async () => {
    const formula = (n: number) => ({ type: "formula", id: id(n), tex: "x^2" });
    const source = document([
      heading(1, 1, "Uvod"),
      formula(2),
      heading(3, 1, "Prilozi", { appendix: true }),
      formula(4),
      { type: "paragraph", id: id(5), children: [{ type: "crossReference", targetId: id(4) }] },
    ]);
    const outcome = validateRichDocument(source, 5);
    if (!outcome.ok || outcome.doc.schemaVersion !== 5) throw new Error(JSON.stringify(outcome));
    const model = buildExportModel(outcome.doc, merlinHr.exportLabels, { kind: "legacy" });
    const saved = renderWorkText(JSON.stringify(source), merlinHr.exportLabels, merlinHr.savedText);
    const text = Buffer.from(saved.bytes).toString("utf8");
    expect(text).toContain("x^2 (1)");
    expect(text).toContain("x^2 (A1)");
    const pdf = await renderWorkPdf(model, "Student Proba", merlinHr.exportLabels.notes);
    const read = (await extractText(await getDocumentProxy(pdf), { mergePages: true })).text;
    expect(read).toContain("x^2 (1)");
    expect(read).toContain("x^2 (A1)");
  });
});
