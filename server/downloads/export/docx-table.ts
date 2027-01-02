// DOCX table and image blocks (contract v4 §5). Pure string builders: the caller
// (docx.ts) owns the package, so relationships and media are handed back, not written.
import type { ExportBlock } from "./model.ts";
import { verifyImage, type ExportImages, type VerifiedImage } from "./image.ts";
import type { PageSetup } from "./docx.ts";
import { xmlEscape } from "./xml.ts";
import type { TableLines } from "../../domain/index.ts";
import { numberedText } from "./docx-fields.ts";
import { cellPlacesOf } from "./table-align.ts";
import { tableFitOf, type Sheet } from "./table-fit.ts";

type TableBlock = Extract<ExportBlock, { kind: "table" }>;
type ImageBlock = Extract<ExportBlock, { kind: "image" }>;
type GroupBlock = Extract<ExportBlock, { kind: "imageGroup" }>;

export const STRIPE_FILL = "#f2f2f2";
const EMU_PER_TWIP = 635;

/** `keep`: the elements that hold the paragraph on a page, before the alignment. */
const cellPara = (
  text: string,
  bold: boolean,
  keep: string,
  align?: "left" | "center" | "right",
  decimalAt?: number,
): string => {
  const props =
    keep +
    (decimalAt !== undefined
      ? `<w:tabs><w:tab w:val="decimal" w:pos="${decimalAt}"/></w:tabs>`
      : align && align !== "left"
        ? `<w:jc w:val="${align}"/>`
        : "");
  return `<w:p>${props && `<w:pPr>${props}</w:pPr>`}<w:r>${bold ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p>`;
};

/** Word's cell margins on both sides, and about the width of a digit at 12 pt, in twips. */
const CELL_MARGINS = 216;
const DIGIT = 120;

/**
 * Where the decimal tab of a column stands: far enough from the right edge for the longest part
 * after the separator (with it). In a table cell Word applies it without a tab character.
 */
function decimalTab(
  rows: TableBlock["rows"],
  column: number,
  width: number,
  header: boolean,
): number {
  const tails = rows.slice(header ? 1 : 0).map((row) => /[.,][^.,]*$/.exec(row[column] ?? ""));
  const tail = Math.max(0, ...tails.map((found) => found?.[0].length ?? 0));
  const inner = Math.max(DIGIT, width - CELL_MARGINS);
  return Math.max(Math.round(inner / 3), inner - tail * DIGIT);
}

/** `keepNext`: something of the same block follows the caption, on the same page. */
const captionPara = (b: TableBlock | ImageBlock | GroupBlock, keepNext: boolean): string =>
  `<w:p><w:pPr><w:pStyle w:val="Caption"/>${keepNext ? "<w:keepNext/>" : ""}</w:pPr>${b.seq ? numberedText(b.caption, b.seq, b.anchor) : `<w:r><w:t xml:space="preserve">${xmlEscape(b.caption)}</w:t></w:r>`}</w:p>`;

const sourcePara = (text: string, keepNext = false): string =>
  `<w:p><w:pPr><w:pStyle w:val="Caption"/>${keepNext ? "<w:keepNext/>" : ""}</w:pPr><w:r><w:t xml:space="preserve">${xmlEscape(text)}</w:t></w:r></w:p>`;

const sum = (widths: readonly number[]): number => widths.reduce((all, width) => all + width, 0);

/**
 * The widths of the columns in twips. Widths of the document (v5) are shares of the whole text
 * width: each edge is rounded, not each width, so the columns always fill it exactly.
 */
export function gridOf(b: TableBlock, columns: number, textWidthTwips: number): number[] {
  const width =
    b.widthPercent === undefined
      ? textWidthTwips
      : Math.round((textWidthTwips * b.widthPercent) / 100);
  if (!b.columnWidths) {
    return new Array<number>(columns).fill(Math.floor(width / columns));
  }
  const total = sum(b.columnWidths);
  let shares = 0;
  let edge = 0;
  return b.columnWidths.map((share) => {
    const start = edge;
    shares += share;
    edge = Math.round((width * shares) / total);
    return edge - start;
  });
}

/** Points: about half of the font size for each character of the longest heading, at most 2 inches. */
const uprightHeight = (heading: readonly string[]): number =>
  Math.min(144, 6 * Math.max(...heading.map((text) => [...text].length)) + 8);

/** TABLICA-WORD-SRV: every line is as strong as the text, as on the student's sheet. */
const line = (side: string): string =>
  `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="000000"/>`;

/** The lines a table is drawn with; the three of the faculty come before the student's choice. */
export type DrawnLines = TableLines | NonNullable<TableBlock["lineStyle"]>;
export const drawnLinesOf = (b: TableBlock, page: PageSetup): DrawnLines =>
  page.tableLines === "three" ? "three" : (b.lineStyle ?? "grid");
/** The texts under the table, its caption aside. */
export const textsUnder = (b: TableBlock): string[] =>
  [b.note, b.source].filter((text) => text !== undefined);

const SIDES: Readonly<Record<DrawnLines, readonly string[]>> = {
  grid: ["top", "left", "bottom", "right", "insideH", "insideV"],
  noVertical: ["top", "bottom", "insideH"],
  none: [],
  outer: ["top", "left", "bottom", "right"],
  three: ["top", "bottom"],
};

/**
 * Table: columns, merged areas, fills and stripes, the lines. The caption is above, or below
 * where the faculty asks for it (NATPIS-SRV); the source is last. `whole`: a table that fits a page
 * is not divided (TABLICA-CIJELA).
 */
export function tableXml(
  b: TableBlock,
  textWidthTwips: number,
  page: PageSetup,
  /** The page it stands on, where a section of the student changes it. */
  sheet?: Sheet,
): string {
  const captionBelow = page.captions?.table === "below";
  const lines = drawnLinesOf(b, page);
  const under = textsUnder(b);
  const columns = b.rows[0]?.length ?? 1;
  const grid = gridOf(b, columns, textWidthTwips);
  const fit = tableFitOf(b, grid, page, sheet);
  // Beside a row taller than a page LibreOffice can lose text of a table kept whole, too.
  const whole = page.tableWhole === true && fit.rows;
  // With an area merged over rows, LibreOffice can lose text for the sake of a repeated heading row,
  // so there the heading stands once.
  const repeats = b.merges.every((m) => m.rowSpan === 1);
  const tops = new Map(b.merges.map((m) => [`${m.row},${m.column}`, m]));
  const covered = (r: number, c: number) =>
    b.merges.find(
      (m) => r >= m.row && r < m.row + m.rowSpan && c >= m.column && c < m.column + m.columnSpan,
    );
  const fills = new Map(b.cellFills.map((f) => [`${f.row},${f.column}`, f.color]));
  const placeOf = cellPlacesOf(b);
  const rows = b.rows
    .map((row, r) => {
      const isHeader = b.header && r === 0;
      const bodyIndex = r - (b.header ? 1 : 0);
      // A whole table keeps each row with the next, and the last one with what stands under it. Word
      // lets go of a table taller than a page, which then goes on between its rows.
      const last = r === b.rows.length - 1;
      const keepNext = last ? captionBelow || (whole && under.length > 0) : whole;
      // The first row is never marked as whole: under a caption that stays with it LibreOffice can
      // leave out the row after it. Its paragraphs keep their lines together instead.
      const keep =
        (keepNext ? "<w:keepNext/>" : "") + (fit.rows && r === 0 ? "<w:keepLines/>" : "");
      const cells: string[] = [];
      for (let c = 0; c < columns; c += 1) {
        const merge = covered(r, c);
        // Only the left cell of a merged area is written; later rows continue it (vMerge).
        if (merge !== undefined && c !== merge.column) continue;
        const fill =
          fills.get(`${r},${c}`) ??
          (isHeader ? b.headerFill : undefined) ??
          (b.stripes && !isHeader && bodyIndex % 2 === 1 ? STRIPE_FILL : undefined);
        const span = merge !== undefined && merge.columnSpan > 1 ? merge.columnSpan : 1;
        const top = tops.get(`${r},${c}`);
        const vMerge =
          merge === undefined || merge.rowSpan === 1
            ? ""
            : top !== undefined
              ? '<w:vMerge w:val="restart"/>'
              : "<w:vMerge/>";
        const { horizontal, vertical } = placeOf(merge?.row ?? r, c);
        const props =
          (b.columnWidths || b.widthPercent !== undefined
            ? `<w:tcW w:w="${sum(grid.slice(c, c + span))}" w:type="dxa"/>`
            : "") +
          (span > 1 ? `<w:gridSpan w:val="${span}"/>` : "") +
          vMerge +
          (isHeader && lines === "three" ? `<w:tcBorders>${line("bottom")}</w:tcBorders>` : "") +
          (fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill.slice(1)}"/>` : "") +
          (isHeader && b.slantedHeaders ? '<w:textDirection w:val="btLr"/>' : "") +
          (vertical === "top" ? "" : `<w:vAlign w:val="${vertical}"/>`);
        const text = top !== undefined || merge === undefined ? (row[c] ?? "") : "";
        // The heading is not a number: it keeps the alignment of the column.
        const decimalAt =
          !isHeader && b.decimalColumns?.includes(c)
            ? decimalTab(b.rows, c, grid[c]!, b.header)
            : undefined;
        cells.push(
          `<w:tc><w:tcPr>${props}</w:tcPr>${cellPara(text, isHeader, keep, horizontal, decimalAt)}</w:tc>`,
        );
      }
      // Word does not grow a row for upright text, so the heading row is given the room for it.
      const minHeight = Math.max(
        b.rowHeights?.[r] ?? 0,
        isHeader && b.slantedHeaders ? uprightHeight(row) : 0,
      );
      const rowProps =
        (fit.rows && r > 0 ? "<w:cantSplit/>" : "") +
        (minHeight > 0 ? `<w:trHeight w:val="${minHeight * 20}" w:hRule="atLeast"/>` : "") +
        (isHeader && repeats ? "<w:tblHeader/>" : "");
      return `<w:tr>${rowProps && `<w:trPr>${rowProps}</w:trPr>`}${cells.join("")}</w:tr>`;
    })
    .join("");
  const gridCols = grid.map((width) => `<w:gridCol w:w="${width}"/>`).join("");
  return (
    (captionBelow ? "" : captionPara(b, true)) +
    `<w:tbl><w:tblPr><w:tblW w:w="${sum(grid)}" w:type="dxa"/>${b.align ? `<w:jc w:val="${b.align}"/>` : ""}<w:tblBorders>${SIDES[lines].map(line).join("")}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${gridCols}</w:tblGrid>${rows}</w:tbl>` +
    (captionBelow ? captionPara(b, under.length > 0) : "") +
    under.map((text, i) => sourcePara(text, i < under.length - 1)).join("") +
    (under.length > 0 || captionBelow ? "" : "<w:p></w:p>")
  );
}

export type ImagePart = {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly type: string;
};

/**
 * Image: the picture cropped and sized as a share of the text width, its caption below, or above
 * where the faculty asks for it (NATPIS-SRV), and the source last. A missing or mismatching attachment prints the "unavailable" line instead.
 */
export type ImageCache = Map<string, { image: VerifiedImage; rel: number }>;

export function imageXml(
  b: ImageBlock,
  images: ExportImages | undefined,
  textWidthTwips: number,
  parts: ImagePart[],
  cache: ImageCache,
  n: number,
  captionAbove: boolean,
): string {
  const head = captionAbove ? captionPara(b, true) : "";
  const tail =
    (captionAbove ? "" : captionPara(b, b.source !== undefined)) +
    (b.source ? sourcePara(b.source) : "");
  const key = b.attachmentId + ":" + b.attachmentSha256;
  const prior = cache.get(key);
  const image: VerifiedImage | null =
    prior?.image ?? verifyImage(images, b.attachmentId, b.attachmentSha256);
  if (image === null) return head + sourcePara(b.unavailable) + tail;
  const crop = b.crop ?? { left: 0, right: 0, top: 0, bottom: 0 };
  const shownW = image.width * (1 - (crop.left + crop.right) / 100);
  const shownH = image.height * (1 - (crop.top + crop.bottom) / 100);
  const cx = Math.round(((textWidthTwips * b.widthPercent) / 100) * EMU_PER_TWIP);
  const cy = Math.max(1, Math.round((cx * shownH) / shownW));
  const rel = prior?.rel ?? parts.length + 1;
  if (!prior) {
    cache.set(key, { image, rel });
    parts.push({
      name: `image${rel}.${image.type === "png" ? "png" : "jpg"}`,
      bytes: image.bytes,
      type: image.type,
    });
  }
  const src = `<a:srcRect l="${crop.left * 1000}" t="${crop.top * 1000}" r="${crop.right * 1000}" b="${crop.bottom * 1000}"/>`;
  const jc = b.align === "center" ? "center" : b.align === "right" ? "right" : "left";
  const extent = `<wp:extent cx="${cx}" cy="${cy}"/>`;
  // Anchor the picture at its paragraph in the text column. Reserve 1/8 inch for the gap.
  const placement = b.wrapText
    ? `<wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0" relativeHeight="${n}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="0">` +
      `<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="column"><wp:align>${jc}</wp:align></wp:positionH>` +
      `<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>` +
      `${extent}<wp:wrapSquare wrapText="${b.wrapText}"/>`
    : `<wp:inline distT="0" distB="0" distL="0" distR="0">${extent}`;
  const drawing =
    `<w:drawing>${placement}` +
    `<wp:docPr id="${n}" name="Image ${n}" descr="${xmlEscape(b.alt ?? b.caption)}"/>` +
    `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>` +
    `<pic:nvPicPr><pic:cNvPr id="${n}" name="image${n}"/><pic:cNvPicPr/></pic:nvPicPr>` +
    `<pic:blipFill><a:blip r:embed="rIdI${rel}"/>${src}<a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
    `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
    `</pic:pic></a:graphicData></a:graphic></wp:${b.wrapText ? "anchor" : "inline"}></w:drawing>`;
  return `${head}<w:p><w:pPr><w:keepNext/><w:jc w:val="${jc}"/></w:pPr><w:r>${drawing}</w:r></w:p>${tail}`;
}

/** A group of images: a table without lines, one image and its own caption in a cell. */
export function imageGroupXml(
  b: GroupBlock,
  textWidthTwips: number,
  image: (item: ImageBlock, width: number) => string,
  captionAbove: boolean,
): string {
  const column = Math.floor(textWidthTwips / b.columns);
  // Word puts 108 twips of margin on each side of a cell.
  const inner = column - 216;
  const rows: string[] = [];
  for (let at = 0; at < b.items.length; at += b.columns) {
    const cells = Array.from({ length: b.columns }, (_, i) => {
      const item = b.items[at + i];
      return `<w:tc><w:tcPr><w:tcW w:w="${column}" w:type="dxa"/></w:tcPr>${item ? image(item, inner) : "<w:p></w:p>"}</w:tc>`;
    });
    rows.push(`<w:tr><w:trPr><w:cantSplit/></w:trPr>${cells.join("")}</w:tr>`);
  }
  const sides = ["top", "left", "bottom", "right", "insideH", "insideV"];
  return (
    (captionAbove ? captionPara(b, true) : "") +
    `<w:tbl><w:tblPr><w:tblW w:w="${column * b.columns}" w:type="dxa"/><w:tblBorders>${sides.map((side) => `<w:${side} w:val="nil"/>`).join("")}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>` +
    `<w:tblGrid>${`<w:gridCol w:w="${column}"/>`.repeat(b.columns)}</w:tblGrid>${rows.join("")}</w:tbl>` +
    (captionAbove ? "<w:p></w:p>" : captionPara(b, false))
  );
}
