// The two files of one submitted work in the Merlin package (SRV-1109, Val 11,
// N-18, C-16): the DOCX of the export (server/downloads/export) and a PDF with
// the same blocks, both from the document of the submitted revision. The
// citations are in the style of the submission (DAN-1678). A note is a raised
// number in the text and stands under "Bilješke" at the end of the PDF, in the
// order and the words of the DOCX. The same document, names, labels and style
// give the same bytes, so the fingerprint a roster names is the fingerprint of
// the file the package carries.
import fontkit from "@cantoo/fontkit";
import { PageSizes, PDFDocument, rgb, type PDFFont, type PDFPage } from "@cantoo/pdf-lib";

import type {
  CanonicalDocumentV4,
  PrintedStyleId,
  VersionedDocument,
} from "../../../domain/index.ts";
import {
  buildExportModel,
  renderDocx,
  type ExportBlock,
  type ExportLabels,
  type ExportModel,
  type ExportRun,
} from "../../export/index.ts";

import { DOCUMENT_FONT_BASE64 } from "./document-font.ts";

export type WorkFiles = { readonly pdf: Uint8Array; readonly docx: Uint8Array };

/** The words of the export, and the title over the notes at the end of the PDF. */
export type WorkFileLabels = ExportLabels & {
  readonly notes: string;
  /** The text of the files of a work this server cannot print (DAN-1684). */
  readonly notPrinted: string;
};

export type WorkFilesInput = {
  readonly document: VersionedDocument;
  /** "Ime Prezime" for the cover; "" when the account has no name pair. */
  readonly student: string;
  readonly labels: WorkFileLabels;
  /** The style of the submission the document is of. */
  readonly citationStyle: PrintedStyleId;
};

const FONT_BYTES = Buffer.from(DOCUMENT_FONT_BASE64, "base64");
const MARGIN = 56;
const INK = rgb(0.12, 0.12, 0.12);
const BODY_SIZE = 11;
const LINE = 15;
const HEADING_SIZE = [18, 15, 13] as const;

/**
 * The export model of any accepted document version. A v1 to v3 document has
 * only the blocks and inline text of v4 (heading, paragraph, bullet, quote,
 * text), which buildExportModel reads the same way.
 */
export function exportModelOf(
  document: VersionedDocument,
  labels: ExportLabels,
  citationStyle: PrintedStyleId,
): ExportModel {
  return buildExportModel(document as CanonicalDocumentV4, labels, {
    kind: "styled",
    style: citationStyle,
  });
}

const plain = (text: string): Piece[] => [{ text }];
const piecesOf = (runs: readonly ExportRun[]): Piece[] =>
  runs.map(({ text, footnote }) =>
    footnote === undefined ? { text } : { text: String(footnote.number), raised: true },
  );

function blockText(block: ExportBlock): { size: number; lines: Piece[][]; indent: number } {
  switch (block.kind) {
    case "heading":
      return {
        size: HEADING_SIZE[block.level - 1] ?? BODY_SIZE,
        lines: [[{ text: `${block.number} ` }, ...piecesOf(block.runs)]],
        indent: 0,
      };
    case "paragraph":
      return { size: BODY_SIZE, lines: [piecesOf(block.runs)], indent: 0 };
    case "bullet":
    case "ordered":
      // One more step of indent per list level (v4 §2.3).
      return {
        size: BODY_SIZE,
        lines: [[{ text: `${block.marker} ` }, ...piecesOf(block.runs)]],
        indent: 12 + 18 * block.level,
      };
    case "quote":
      return { size: BODY_SIZE, lines: [piecesOf(block.runs)], indent: 24 };
    case "code":
      return { size: BODY_SIZE - 1, lines: [...block.lines, block.caption].map(plain), indent: 12 };
    case "box":
      return {
        size: BODY_SIZE,
        lines: [plain(block.label), ...block.paragraphs.map(piecesOf)],
        indent: 12,
      };
    case "formula":
      return { size: BODY_SIZE, lines: [plain(`${block.tex} (${block.number})`)], indent: 24 };
    case "pageBreak":
      return { size: BODY_SIZE, lines: [], indent: 0 };
    case "table":
      return {
        size: BODY_SIZE,
        lines: [
          block.caption,
          ...block.rows.map((row) => row.join(" | ")),
          ...(block.source === undefined ? [] : [block.source]),
        ].map(plain),
        indent: 0,
      };
    case "image":
      return {
        size: BODY_SIZE,
        lines: [block.caption, ...(block.source === undefined ? [] : [block.source])].map(plain),
        indent: 0,
      };
  }
}

/** The notes of a block in the order they are referred to. */
function notesOf(block: ExportBlock): NonNullable<ExportRun["footnote"]>[] {
  const runs = block.kind === "box" ? block.paragraphs.flat() : "runs" in block ? block.runs : [];
  return runs.flatMap(({ footnote }) => (footnote === undefined ? [] : [footnote]));
}

/** A part of a line: `raised` is the number of a note, small and above the text it follows. */
export type Piece = { readonly text: string; readonly raised?: true };

const RAISED = 0.65;
const RAISED_BY = 0.35;

/**
 * A character the embedded subset has no glyph for prints as "?", never as nothing. A letter typed
 * with its accent apart ("c" and U+030C) is joined first, so it prints as one letter.
 */
function printable(known: ReadonlySet<number>, text: string): string {
  let out = "";
  for (const ch of text.normalize("NFC").replace(/\s+/gu, " "))
    out += known.has(ch.codePointAt(0)!) ? ch : "?";
  return out;
}

const widthOf = (font: PDFFont, { text, raised }: Piece, size: number): number =>
  font.widthOfTextAtSize(text, raised ? size * RAISED : size);

/** The words of the pieces; a note number belongs to the word it follows. */
function wordsOf(pieces: readonly Piece[]): Piece[][] {
  const words: Piece[][] = [[]];
  for (const piece of pieces) {
    for (const [i, text] of piece.text.split(" ").entries()) {
      if (i > 0) words.push([]);
      if (text !== "") words.at(-1)!.push({ ...piece, text });
    }
  }
  return words;
}

/** A word wider than the line is split by code points, so nothing is drawn past the margin. */
function split(font: PDFFont, word: Piece[], size: number, width: number): Piece[][] {
  const total = word.reduce((sum, piece) => sum + widthOf(font, piece, size), 0);
  if (total <= width) return [word];
  const out: Piece[][] = [[]];
  let used = 0;
  for (const piece of word) {
    let part = "";
    for (const ch of piece.text) {
      const begun = part !== "" || out.at(-1)!.length > 0;
      if (begun && used + widthOf(font, { ...piece, text: part + ch }, size) > width) {
        if (part !== "") out.at(-1)!.push({ ...piece, text: part });
        out.push([]);
        part = "";
        used = 0;
      }
      part += ch;
    }
    out.at(-1)!.push({ ...piece, text: part });
    used += widthOf(font, { ...piece, text: part }, size);
  }
  return out;
}

/** The lines of one paragraph, none wider than `width` (a single glyph excepted). */
export function wrap(
  font: PDFFont,
  pieces: readonly Piece[],
  size: number,
  width: number,
): Piece[][] {
  const space = font.widthOfTextAtSize(" ", size);
  const lines: Piece[][] = [];
  let line: Piece[] = [];
  let used = 0;
  for (const word of wordsOf(pieces).flatMap((w) => split(font, w, size, width))) {
    const wide = word.reduce((sum, piece) => sum + widthOf(font, piece, size), 0);
    if (line.length > 0 && used + space + wide > width) {
      lines.push(line);
      line = [];
    }
    used = line.length > 0 ? used + space + wide : wide;
    if (line.length > 0) line.push({ text: " " });
    line.push(...word);
  }
  lines.push(line);
  return lines.map(joined);
}

/** Neighbouring pieces of the same kind as one, so a line without a note is drawn at once. */
function joined(line: readonly Piece[]): Piece[] {
  const out: Piece[] = [];
  for (const piece of line) {
    const last = out.at(-1);
    if (last !== undefined && last.raised === piece.raised)
      out[out.length - 1] = { ...last, text: last.text + piece.text };
    else out.push(piece);
  }
  return out;
}

/** The PDF of the work: a cover line with the student and title, the blocks, then the notes. */
export async function renderWorkPdf(
  model: ExportModel,
  student: string,
  notesHeading: string,
): Promise<Uint8Array> {
  const pdf = await PDFDocument.create({ updateMetadata: false });
  pdf.registerFontkit(fontkit);
  if (model.title !== "") pdf.setTitle(model.title);
  const font = await pdf.embedFont(FONT_BYTES, { subset: true });
  const known = new Set(font.getCharacterSet());
  const [width, height] = PageSizes.A4;
  let page: PDFPage = pdf.addPage(PageSizes.A4);
  let y = height - MARGIN;
  const newPage = () => {
    page = pdf.addPage(PageSizes.A4);
    y = height - MARGIN;
  };
  const write = (pieces: readonly Piece[], size: number, indent: number) => {
    const shown = pieces.map((piece) => ({ ...piece, text: printable(known, piece.text) }));
    for (const line of wrap(font, shown, size, width - 2 * MARGIN - indent)) {
      if (y - size < MARGIN) newPage();
      let x = MARGIN + indent;
      for (const piece of line) {
        const { text, raised } = piece;
        const at = raised
          ? { y: y - size + size * RAISED_BY, size: size * RAISED }
          : { y: y - size, size };
        page.drawText(text, { x, ...at, font, color: INK });
        x += widthOf(font, piece, size);
      }
      y -= Math.max(LINE, size + 4);
    }
  };
  if (student !== "") write(plain(student), BODY_SIZE, 0);
  if (model.title !== "") write(plain(model.title), HEADING_SIZE[0], 0);
  y -= LINE;
  for (const block of model.blocks) {
    if (block.kind === "pageBreak") {
      newPage();
      continue;
    }
    const { size, lines, indent } = blockText(block);
    for (const line of lines) write(line, size, indent);
    y -= LINE / 2;
  }
  const notes = model.blocks.flatMap(notesOf);
  if (notes.length > 0) {
    y -= LINE;
    write(plain(notesHeading), HEADING_SIZE[1], 0);
    y -= LINE / 2;
  }
  for (const { number, runs } of notes) {
    write(
      [{ text: String(number), raised: true }, { text: " " }, ...piecesOf(runs)],
      BODY_SIZE - 1,
      0,
    );
  }
  return pdf.save();
}

/** Both files of one submitted work. */
export async function renderWorkFiles(input: WorkFilesInput): Promise<WorkFiles> {
  const model = exportModelOf(input.document, input.labels, input.citationStyle);
  const docx = renderDocx(model, {
    institution: "",
    unit: "",
    workType: "",
    student: input.student,
    mentor: "",
  });
  return { pdf: await renderWorkPdf(model, input.student, input.labels.notes), docx };
}
