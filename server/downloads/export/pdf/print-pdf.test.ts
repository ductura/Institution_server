import { PDFDict, PDFDocument, PDFName, StandardFonts } from "@cantoo/pdf-lib";
import { extractText, getDocumentProxy } from "unpdf";
import { describe, expect, it } from "vitest";

import { merlinHr } from "../../../../locales/index.ts";
import { freezeExportSnapshot } from "../../../domain/index.ts";
import { A4_PAGE, type ExportLabels } from "../index.ts";
import { createPrintPdf, layOutPdf, PdfPageRangeError } from "./index.ts";

async function work(count: number): Promise<Buffer> {
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  for (let page = 1; page <= count; page += 1) {
    document.addPage([595, 842]).drawText(`Stranica${page}`, { x: 50, y: 800, size: 12, font });
  }
  return Buffer.from(await document.save());
}

async function pageTexts(pdf: Buffer): Promise<string[]> {
  const { text } = await extractText(await getDocumentProxy(new Uint8Array(pdf)));
  return text.map((page) => page.replace(/\s+/gu, " ").trim());
}

const range = (from: number, to: number = from) => ({ from, to });

describe("laying out a PDF for printing", () => {
  it("leaves the bytes untouched when nothing is asked for", async () => {
    const source = await work(2);
    const printed = await layOutPdf(source, { pages: null, pagesPerSheet: 1 }, null);
    expect(printed.pdf).toBe(source);
    expect(printed).toMatchObject({ documentPages: 2, pageCount: 2 });
  });

  it("marks every page", async () => {
    const printed = await layOutPdf(await work(3), { pages: null, pagesPerSheet: 1 }, "NACRT");
    const texts = await pageTexts(printed.pdf);
    expect(texts).toHaveLength(3);
    texts.forEach((text, index) => {
      expect(text).toContain(`Stranica${index + 1}`);
      expect(text).toContain("NACRT");
    });
  });

  it("keeps the chosen pages once each, in the order of the work", async () => {
    const printed = await layOutPdf(
      await work(6),
      { pages: [range(5, 6), range(2), range(5)], pagesPerSheet: 1 },
      null,
    );
    expect(await pageTexts(printed.pdf)).toEqual(["Stranica2", "Stranica5", "Stranica6"]);
    expect(printed).toMatchObject({ documentPages: 6, pageCount: 3 });
  });

  it("keeps nothing of a page left out, even when a chosen page links to it", async () => {
    const source = await PDFDocument.load(await work(3));
    const [first, , third] = source.getPages();
    const link = source.context.obj({
      ["Type"]: "Annot",
      ["Subtype"]: "Link",
      ["Rect"]: [0, 0, 10, 10],
      ["Dest"]: [third!.ref, "Fit"],
    });
    first!.node.set(PDFName.of("Annots"), source.context.obj([source.context.register(link)]));

    const printed = await layOutPdf(
      Buffer.from(await source.save()),
      { pages: [range(1)], pagesPerSheet: 1 },
      null,
    );
    const kept = (await PDFDocument.load(printed.pdf)).context
      .enumerateIndirectObjects()
      .filter(([, object]) => object instanceof PDFDict)
      .filter(([, object]) => (object as PDFDict).get(PDFName.of("Type")) === PDFName.of("Page"));
    expect(kept).toHaveLength(1);
  });

  it("puts an empty page on a shared sheet", async () => {
    const source = await PDFDocument.create();
    source.addPage();
    const printed = await layOutPdf(
      Buffer.from(await source.save()),
      { pages: null, pagesPerSheet: 2 },
      null,
    );
    expect(printed.pageCount).toBe(1);
  });

  it("puts two marked pages side by side on a turned sheet", async () => {
    const printed = await layOutPdf(await work(3), { pages: null, pagesPerSheet: 2 }, "NACRT");
    const [first, second] = await pageTexts(printed.pdf);
    expect(first).toMatch(/Stranica1.*NACRT.*Stranica2.*NACRT/u);
    expect(second).toMatch(/Stranica3.*NACRT/u);
    expect(printed).toMatchObject({ documentPages: 3, pageCount: 2 });
    const sheet = (await PDFDocument.load(printed.pdf)).getPage(0).getSize();
    expect(sheet).toEqual({ width: 842, height: 595 });
  });

  it.each([[[range(0)]], [[range(3, 2)]], [[range(2, 4)]], [[range(1.5)]], [[]]])(
    "refuses the range %j of a three-page work",
    async (pages) => {
      const source = await work(3);
      await expect(layOutPdf(source, { pages, pagesPerSheet: 1 }, null)).rejects.toThrow(
        PdfPageRangeError,
      );
    },
  );
});

describe("the printed PDF of a work", () => {
  const labels: ExportLabels = {
    listing: "Listing",
    table: "Table",
    image: "Figure",
    source: "Source:",
    imageUnavailable: "Image unavailable.",
    music: { abc: "Notni zapis (ABC)", musicxml: "Notni zapis (MusicXML)" },
    citations: merlinHr.exportLabels.citations,
    literature: merlinHr.exportLabels.literature,
    codeRoles: { output: "Izlaz", before: "Prije", after: "Poslije" },
    codeLines: "redci",
    license: "License:",
    boxes: {
      definition: "",
      theorem: "",
      lemma: "",
      corollary: "",
      example: "",
      remark: "",
      proof: "",
    },
  };
  const snapshot = (kind: "saved" | "submitted") =>
    freezeExportSnapshot({
      document: { schemaVersion: 4, nodes: [], sources: [] },
      versionId: "demo-revision",
      kind,
      pageSetup: A4_PAGE,
      cover: { institution: "Demo", unit: "", workType: "", student: "", mentor: "" },
      expiresAt: "2026-11-22T00:00:00Z",
      citations: { kind: "legacy" },
    });
  const options = { mark: "draft", pages: null, pagesPerSheet: 1 } as const;

  it.each([
    ["saved", "draft", true],
    ["submitted", null, false],
  ] as const)("marks a %s version: %s", async (kind, mark, marked) => {
    const source = await work(1);
    const printed = await createPrintPdf(
      snapshot(kind),
      labels,
      async () => source,
      options,
      "NACRT",
    );
    expect(printed).toMatchObject({ format: "pdf", mark, reportHash: null, pageCount: 1 });
    expect((await pageTexts(printed.pdf))[0]?.includes("NACRT")).toBe(marked);
  });
});
