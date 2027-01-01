// The two files of one submitted work in the Merlin package (SRV-1109, Val 11,
// N-18, C-16): the DOCX of the export (server/downloads/export) and a PDF with
// the same blocks, both from the document of the submitted revision. The
// citations are in the style of the submission (DAN-1678). A note is a raised
// number in the text and stands under "Bilješke" at the end of the PDF, in the
// order and the words of the DOCX. The same document, names, labels and style
// give the same bytes, so the fingerprint a roster names is the fingerprint of
// the file the package carries.
import fontkit from "@cantoo/fontkit";
import {
  beginText,
  endText,
  PageSizes,
  PDFArray,
  PDFContentStream,
  PDFDocument,
  PDFOperator,
  PDFOperatorNames,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setFillingColor,
  setFontAndSize,
  setTextMatrix,
  type PDFFont,
  type PDFName,
  type PDFPage,
} from "@cantoo/pdf-lib";

import {
  nfcInParts,
  type PrintedStyleId,
  type RichDocument,
  type VersionedDocument,
} from "../../../domain/index.ts";
import {
  buildExportModel,
  withoutIndex,
  CHECKBOX_MARKERS,
  renderDocx,
  type ExportBlock,
  type ExportLabels,
  type ExportModel,
  type ExportRun,
  type Layout,
  textsUnder,
} from "../../export/index.ts";

import { DOCUMENT_FONT_BASE64 } from "./document-font.ts";
import { drawTable, headOf, layoutTable, type Sheet, type Writer } from "./table.ts";

export type WorkFiles = { readonly pdf: Uint8Array; readonly docx: Uint8Array };

/** The words of the export, and the title over the notes at the end of the PDF. */
export type WorkFileLabels = ExportLabels & {
  readonly notes: string;
  /** The text of the files of a work this server cannot print (DAN-1684). */
  readonly notPrinted: string;
  /** The text of the PDF of a work longer than `MAX_PAGES`; its DOCX carries the whole work. */
  readonly tooLong: string;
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
/** More pages than any work has; past it the PDF says where the whole work is. */
export const MAX_PAGES = 2000;
/** How long the drawing may hold the process before other requests get their turn, in ms. */
const TURN_MS = 20;

/** Lets the requests that wait go on. */
const nextTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

class TooManyPages extends Error {}

/**
 * The export model of any accepted document version. A v1 to v3 document has
 * only the blocks and inline text of v4 (heading, paragraph, bullet, quote,
 * text), which buildExportModel reads the same way; v5 is read as it is.
 */
export function exportModelOf(
  document: VersionedDocument,
  labels: ExportLabels,
  citationStyle: PrintedStyleId,
): ExportModel {
  return buildExportModel(document as RichDocument, labels, {
    kind: "styled",
    style: citationStyle,
  });
}

const plain = (text: string): Piece[] => [{ text }];
const piecesOf = (runs: readonly ExportRun[]): Piece[] =>
  runs.map(({ text, footnote, strike, lineBreak }) => {
    if (lineBreak) return { text: "", lineBreak };
    return footnote === undefined
      ? { text, ...(strike ? { struck: true } : {}) }
      : { text: String(footnote.number), raised: true };
  });

/** The parts between the line breaks the student put in; the pieces themselves without one. */
function partsOf(pieces: readonly Piece[]): Piece[][] {
  const parts: Piece[][] = [[]];
  for (const piece of pieces) {
    if (piece.lineBreak) parts.push([]);
    else parts.at(-1)!.push(piece);
  }
  return parts;
}

type BlockText = {
  size: number;
  lines: Piece[][];
  indent: number;
  /** v5: the alignment and the indent of each line of `lines`. */
  layouts?: readonly (Layout | undefined)[];
};

function blockText(block: ExportBlock): BlockText {
  switch (block.kind) {
    case "heading":
      return {
        size: HEADING_SIZE[block.level - 1] ?? BODY_SIZE,
        lines: [[{ text: `${block.number} ` }, ...piecesOf(block.runs)]],
        indent: 0,
      };
    case "paragraph":
      return { size: BODY_SIZE, lines: [piecesOf(block.runs)], indent: 0, layouts: [block] };
    case "bullet":
    case "ordered":
      // One more step of indent per list level (v4 §2.3).
      return {
        size: BODY_SIZE,
        lines: [[{ text: `${markerText(block)} ` }, ...piecesOf(block.runs)]],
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
        layouts: [undefined, ...(block.layouts ?? [])],
      };
    case "formula":
      return { size: BODY_SIZE, lines: [plain(`${block.tex} (${block.number})`)], indent: 24 };
    case "pageBreak":
      return { size: BODY_SIZE, lines: [], indent: 0 };
    case "imageGroup":
      return {
        size: BODY_SIZE,
        lines: [
          ...block.items.flatMap((item) => [
            item.caption,
            ...(item.source === undefined ? [] : [item.source]),
          ]),
          block.caption,
        ].map(plain),
        indent: 0,
      };
    case "table": // The words around it; the table itself is drawn (table.ts).
      return {
        size: BODY_SIZE,
        lines: [block.caption, ...textsUnder(block)].map(plain),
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

/**
 * A part of a line: `raised` is the number of a note, small and above the text it follows, and
 * `struck` is text the student crossed out (v5). `lineBreak` ends the line (v5 §2.23).
 */
export type Piece = {
  readonly text: string;
  readonly raised?: true;
  readonly struck?: true;
  readonly lineBreak?: true;
};

/** One step of the indent of a paragraph (v5): 360 twips, as in the DOCX. */
const INDENT_STEP = 18;

/** The font of the PDF has no "☒"; a finished task prints as "☑", which it draws without colour. */
const markerText = (block: Extract<ExportBlock, { kind: "bullet" | "ordered" }>): string =>
  block.kind === "bullet" &&
  block.ownMarker === "checkbox" &&
  block.marker === CHECKBOX_MARKERS.checked
    ? "☑"
    : block.marker;

const RAISED = 0.65;
const RAISED_BY = 0.35;

/**
 * A character the embedded subset has no glyph for prints as "?", never as nothing. A letter typed
 * with its accent apart ("c" and U+030C) is joined first, so it prints as one letter.
 */
function printable(known: ReadonlySet<number>, text: string): string {
  let out = "";
  for (const ch of nfcInParts(text).replace(/\s+/gu, " "))
    out += known.has(ch.codePointAt(0)!) ? ch : "?";
  return out;
}

const widthOf = (font: PDFFont, { text, raised }: Piece, size: number): number =>
  font.widthOfTextAtSize(text, raised ? size * RAISED : size);

/** The width of each character at size 1000, read from a font once. */
const unitWidths = new WeakMap<PDFFont, Map<string, number>>();
function unitWidthsOf(font: PDFFont): (ch: string) => number {
  const known = unitWidths.get(font) ?? new Map<string, number>();
  unitWidths.set(font, known);
  return (ch) => {
    const width = known.get(ch) ?? font.widthOfTextAtSize(ch, 1000);
    known.set(ch, width);
    return width;
  };
}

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

/**
 * A word wider than the line is split by code points, so nothing is drawn past the margin. The
 * width of a part is the sum of its characters: the font of the work neither kerns nor joins them.
 */
function split(font: PDFFont, word: Piece[], size: number, width: number): Piece[][] {
  const total = word.reduce((sum, piece) => sum + widthOf(font, piece, size), 0);
  if (total <= width) return [word];
  const unitWidth = unitWidthsOf(font);
  const out: Piece[][] = [[]];
  let used = 0;
  for (const piece of word) {
    // Added up at size 1000 and scaled once, as the font itself measures a text.
    const scale = (piece.raised ? size * RAISED : size) / 1000;
    let part = "";
    let units = 0;
    for (const ch of piece.text) {
      const wide = unitWidth(ch);
      const begun = part !== "" || out.at(-1)!.length > 0;
      if (begun && used + (units + wide) * scale > width) {
        if (part !== "") out.at(-1)!.push({ ...piece, text: part });
        out.push([]);
        part = "";
        units = 0;
        used = 0;
      }
      part += ch;
      units += wide;
    }
    out.at(-1)!.push({ ...piece, text: part });
    used += units * scale;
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
    // The line through two words also crosses the space between them.
    if (line.length > 0)
      line.push(
        line.at(-1)!.struck && word[0]?.struck ? { text: " ", struck: true } : { text: " " },
      );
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
    if (last !== undefined && last.raised === piece.raised && last.struck === piece.struck)
      out[out.length - 1] = { ...last, text: last.text + piece.text };
    else out.push(piece);
  }
  return out;
}

/** The height of the line through struck text, as a share of the size above the baseline. */
const STRUCK_AT = 0.28;

const spacesOf = (text: string): number => text.split(" ").length - 1;

type TextAt = { readonly x: number; readonly y: number; readonly size: number };

/** The name of the font on a page, given once. */
const fontKeys = new WeakMap<PDFPage, PDFName>();
function fontKeyOf(page: PDFPage, font: PDFFont): PDFName {
  const key = fontKeys.get(page) ?? page.node.newFontDictionary(font.name, font.ref);
  fontKeys.set(page, key);
  return key;
}

/**
 * Text of a justified line, `gap` wider at every space. One operator for the whole piece: a word
 * drawn on its own would make the file many times larger.
 */
function drawSpaced(page: PDFPage, font: PDFFont, text: string, gap: number, at: TextAt): void {
  // An adjustment is in thousandths of the size, and a negative one moves the next glyph right.
  const wider = ` ${(-gap * 1000) / at.size} `;
  const words = text.split(" ");
  const shown = words.map((word, i) => {
    const part = i === words.length - 1 ? word : `${word} `;
    return part === "" ? "" : font.encodeText(part).toString();
  });
  page.pushOperators(
    pushGraphicsState(),
    beginText(),
    setFillingColor(INK),
    setFontAndSize(fontKeyOf(page, font), at.size),
    setTextMatrix(1, 0, 0, 1, at.x, at.y),
    PDFOperator.of(PDFOperatorNames.ShowTextAdjusted, [`[${shown.join(wider)}]`]),
    endText(),
    popGraphicsState(),
  );
}
/** Where an aligned line starts, and how much wider each of its spaces is (v5). */
function placed(
  line: readonly Piece[],
  align: Layout["align"],
  free: number,
  last: boolean,
): { start: number; gap: number } {
  if (align === "right") return { start: free, gap: 0 };
  if (align === "center") return { start: free / 2, gap: 0 };
  const spaces = line.reduce((sum, { text }) => sum + spacesOf(text), 0);
  // The last line of a justified paragraph keeps its own width, as in Word.
  if (align !== "justify" || last || spaces === 0) return { start: 0, gap: 0 };
  return { start: 0, gap: Math.max(0, free) / spaces };
}

/**
 * Closes a page nothing more is drawn on: its content is packed now, as saving would pack it, and
 * the drawing operators, many times larger, are let go.
 */
function closePage(page: PDFPage): void {
  const contents = page.node.Contents();
  if (!(contents instanceof PDFArray)) return;
  for (const ref of contents.asArray()) {
    const stream = page.doc.context.lookup(ref);
    if (!(stream instanceof PDFContentStream)) continue;
    stream.getContents();
    stream["operators"].length = 0;
  }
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
  let [width, height] = PageSizes.A4;
  let page: PDFPage = pdf.addPage([width, height]);
  let y = height - MARGIN;
  let pages = 1;
  const drawn: PDFPage[] = [];
  const newPage = () => {
    if (pages === MAX_PAGES) throw new TooManyPages();
    pages += 1;
    drawn.push(page);
    page = pdf.addPage([width, height]);
    y = height - MARGIN;
  };
  let since = performance.now();
  /** Closes the pages behind the one being written, and lets other requests go on meanwhile. */
  const settle = async () => {
    do {
      const done = drawn.shift();
      if (done !== undefined) closePage(done);
      if (performance.now() - since < TURN_MS) continue;
      await nextTurn();
      since = performance.now();
    } while (drawn.length > 0);
  };
  /** The next block stands on a page of this orientation; a page still empty is turned. */
  const turn = (landscape: boolean) => {
    if (landscape === width > height) return;
    const empty = y === height - MARGIN;
    [width, height] = [height, width];
    if (!empty) return newPage();
    page.setSize(width, height);
    y = height - MARGIN;
  };
  const writer: Writer = {
    font,
    ink: INK,
    printable: (text) => printable(known, text),
    wrap: (text, size, room) =>
      wrap(font, plain(text), size, room).map((line) => line.map((piece) => piece.text).join("")),
  };
  const sheet: Sheet = {
    get page() {
      return page;
    },
    get y() {
      return y;
    },
    get full() {
      return height - 2 * MARGIN;
    },
    left: MARGIN,
    bottom: MARGIN,
    moveTo: (at) => {
      y = at;
    },
    newPage,
  };
  /** A table on the page the student gave it, its caption with its first rows. */
  const writeTable = (block: Extract<ExportBlock, { kind: "table" }>) => {
    const room = width - 2 * MARGIN;
    const table = layoutTable(block, room, writer);
    const heightOf = (text: string | undefined) =>
      text === undefined
        ? 0
        : LINE * writer.wrap(writer.printable(text), BODY_SIZE, room).length + LINE / 3;
    const caption = heightOf(block.caption);
    const under = textsUnder(block);
    const source = under.reduce((all, text) => all + heightOf(text), 0);
    const start =
      caption + headOf(table, sheet.full, caption) + (table.rows.length < 3 ? source : 0);
    if (y - start < MARGIN && y < height - MARGIN) newPage();
    write(plain(block.caption), BODY_SIZE, 0);
    y -= LINE / 3;
    drawTable(sheet, table, writer, caption, source);
    y -= LINE / 3;
    for (const text of under) write(plain(text), BODY_SIZE, 0);
  };
  const write = (pieces: readonly Piece[], size: number, base: number, layout?: Layout) => {
    const shown = pieces.map((piece) => ({ ...piece, text: printable(known, piece.text) }));
    const indent = base + INDENT_STEP * (layout?.indent ?? layout?.style?.layout.indent ?? 0);
    const room = width - 2 * MARGIN - indent;
    const lines = partsOf(shown).flatMap((part) =>
      wrap(font, part, size, room).map((line, i, all) => ({ line, last: i === all.length - 1 })),
    );
    for (const { line, last } of lines) {
      if (y - size < MARGIN) newPage();
      const free = room - line.reduce((sum, piece) => sum + widthOf(font, piece, size), 0);
      const { start, gap } = placed(line, layout?.align ?? layout?.style?.layout.align, free, last);
      let x = MARGIN + indent + start;
      for (const piece of line) {
        const { text, raised } = piece;
        const at = raised
          ? { y: y - size + size * RAISED_BY, size: size * RAISED }
          : { y: y - size, size };
        if (gap === 0) page.drawText(text, { x, ...at, font, color: INK });
        else drawSpaced(page, font, text, gap, { x, ...at });
        const end = x + widthOf(font, piece, size) + gap * spacesOf(text);
        if (piece.struck) {
          const middle = y - size + size * STRUCK_AT;
          page.drawLine({
            start: { x, y: middle },
            end: { x: end, y: middle },
            thickness: size / 16,
            color: INK,
          });
        }
        x = end;
      }
      y -= Math.max(LINE, size + 4);
    }
  };
  if (student !== "") write(plain(student), BODY_SIZE, 0);
  if (model.title !== "") write(plain(model.title), HEADING_SIZE[0], 0);
  y -= LINE;
  for (const block of model.blocks) {
    await settle();
    if (block.kind === "pageBreak") {
      newPage();
      continue;
    }
    turn(block.kind === "table" && block.landscape);
    if (block.kind === "table") writeTable(block);
    else {
      const { size, lines, indent, layouts } = blockText(block);
      for (const [i, line] of lines.entries()) write(line, size, indent, layouts?.[i]);
    }
    y -= LINE / 2;
  }
  const notes = model.blocks.flatMap(notesOf);
  if (notes.length > 0) {
    turn(false);
    y -= LINE;
    write(plain(notesHeading), HEADING_SIZE[1], 0);
    y -= LINE / 2;
  }
  for (const { number, runs } of notes) {
    await settle();
    write(
      [{ text: String(number), raised: true }, { text: " " }, ...piecesOf(runs)],
      BODY_SIZE - 1,
      0,
    );
  }
  await settle();
  return pdf.save();
}

/** One paragraph that stands in place of the work. */
const noticeOf = (text: string): ExportBlock[] => [
  {
    kind: "paragraph",
    runs: [{ text, bold: false, italic: false, superscript: false, subscript: false }],
  },
];

async function renderFiles(input: WorkFilesInput): Promise<WorkFiles> {
  const model = exportModelOf(input.document, input.labels, input.citationStyle);
  const docx = renderDocx(model, {
    institution: "",
    unit: "",
    workType: "",
    student: input.student,
    mentor: "",
  });
  // The index of terms is Word's: the PDF is laid out without it.
  const printed = exportModelOf(input.document, withoutIndex(input.labels), input.citationStyle);
  const pdfOf = (of: ExportModel) => renderWorkPdf(of, input.student, input.labels.notes);
  try {
    return { pdf: await pdfOf(printed), docx };
  } catch (error) {
    if (!(error instanceof TooManyPages)) throw error;
    return { pdf: await pdfOf({ ...printed, blocks: noticeOf(input.labels.tooLong) }), docx };
  }
}

/** The work being written; the next one starts when it is done, also when it failed. */
let writing: Promise<unknown> = Promise.resolve();

/** Both files of one submitted work. One work is written at a time in a process. */
export function renderWorkFiles(input: WorkFilesInput): Promise<WorkFiles> {
  const files = writing.then(() => renderFiles(input));
  writing = files.catch(() => undefined);
  return files;
}
