import { degrees, PDFDocument, PDFName, rgb, StandardFonts } from "@cantoo/pdf-lib";

import type { ExportSnapshot } from "../../../domain/index.ts";
import type { ExportLabels, WorkImageLoader } from "../index.ts";
import { createSnapshotPdf, type ConvertDocx } from "./snapshot-pdf.ts";

export type PdfPrintOptions = {
  mark: "draft" | null;
  /** Physical pages counted from 1; null prints the whole work. */
  pages: readonly { from: number; to: number }[] | null;
  pagesPerSheet: 1 | 2;
};

export class PdfPageRangeError extends Error {}

/** Pages are printed once each, in the order they have in the work. */
function selectedPages(ranges: NonNullable<PdfPrintOptions["pages"]>, count: number): number[] {
  const selected = new Set<number>();
  for (const { from, to } of ranges) {
    if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to > count) {
      throw new PdfPageRangeError("Page range is outside the work");
    }
    for (let page = from; page <= to; page += 1) selected.add(page - 1);
  }
  if (selected.size === 0) throw new PdfPageRangeError("No page is selected");
  return [...selected].sort((left, right) => left - right);
}

async function stampPages(document: PDFDocument, text: string) {
  const font = await document.embedFont(StandardFonts.HelveticaBold);
  for (const page of document.getPages()) {
    const { width, height } = page.getSize();
    const angle = Math.atan2(height, width);
    const size = (Math.hypot(width, height) * 0.6) / font.widthOfTextAtSize(text, 1);
    const length = font.widthOfTextAtSize(text, size);
    const rise = font.heightAtSize(size, { descender: false });
    page.drawText(text, {
      x: width / 2 - (length * Math.cos(angle)) / 2 + (rise * Math.sin(angle)) / 2,
      y: height / 2 - (length * Math.sin(angle)) / 2 - (rise * Math.cos(angle)) / 2,
      size,
      font,
      rotate: degrees((angle * 180) / Math.PI),
      color: rgb(0.5, 0.5, 0.5),
      opacity: 0.25,
    });
  }
}

/** Two pages side by side on a sheet turned by a quarter, each scaled to its half. */
async function twoPerSheet(source: PDFDocument): Promise<PDFDocument> {
  const sheets = await PDFDocument.create();
  // A page with nothing on it has no content to embed until it is given an empty one.
  for (const page of source.getPages()) {
    if (page.node.Contents() === undefined) page.drawRectangle({ width: 0, height: 0, opacity: 0 });
  }
  const pages = await sheets.embedPages(source.getPages());
  const first = source.getPage(0).getSize();
  const width = Math.max(first.width, first.height);
  const height = Math.min(first.width, first.height);
  for (let index = 0; index < pages.length; index += 2) {
    const sheet = sheets.addPage([width, height]);
    pages.slice(index, index + 2).forEach((page, side) => {
      const scale = Math.min(width / 2 / page.width, height / page.height);
      sheet.drawPage(page, {
        x: (width / 2) * side + (width / 2 - page.width * scale) / 2,
        y: (height - page.height * scale) / 2,
        xScale: scale,
        yScale: scale,
      });
    });
  }
  return sheets;
}

/** Lays out an already rendered PDF for printing; markText is null for an unmarked copy. */
export async function layOutPdf(
  pdf: Buffer,
  { pages, pagesPerSheet }: Omit<PdfPrintOptions, "mark">,
  markText: string | null,
): Promise<{ pdf: Buffer; documentPages: number; pageCount: number }> {
  let document = await PDFDocument.load(pdf, { updateMetadata: false });
  const documentPages = document.getPageCount();
  const selection = pages === null ? null : selectedPages(pages, documentPages);
  if (selection === null && pagesPerSheet === 1 && markText === null) {
    return { pdf, documentPages, pageCount: documentPages };
  }
  if (selection !== null && selection.length < documentPages) {
    // A new file, so nothing from the pages left out stays inside it.
    const part = await PDFDocument.create();
    // A link (a table of contents) points at another page and would drag its copy along.
    for (const index of selection) document.getPage(index).node.delete(PDFName.of("Annots"));
    for (const page of await part.copyPages(document, selection)) part.addPage(page);
    document = part;
  }
  if (markText !== null) await stampPages(document, markText);
  if (pagesPerSheet === 2) {
    // Embedding reads the saved pages, including the mark drawn just above.
    document = await twoPerSheet(await PDFDocument.load(await document.save()));
  }
  return {
    pdf: Buffer.from(await document.save()),
    documentPages,
    pageCount: document.getPageCount(),
  };
}

/** The plain PDF of a work laid out for printing. It is never labelled as PDF/A. */
export async function createPrintPdf(
  snapshot: ExportSnapshot,
  labels: ExportLabels,
  convert: ConvertDocx,
  options: PdfPrintOptions,
  draftText: string,
  load?: WorkImageLoader,
) {
  const plain = await createSnapshotPdf(snapshot, labels, convert, undefined, load);
  // A submitted version is never marked as a draft.
  const mark = snapshot.kind === "submitted" ? null : options.mark;
  const printed = await layOutPdf(plain.pdf, options, mark === null ? null : draftText);
  return { ...printed, docx: plain.docx, format: "pdf", mark, reportHash: null } as const;
}
