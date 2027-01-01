// ODT (OpenDocument Text 1.2) writer for an export model: cover page, then the blocks of the
// work, as renderDocx does for DOCX. Same input, same bytes (stored ZIP, fixed time, styles
// numbered by first use). The package is plain ODF XML written here; LibreOffice, Word and
// Google Docs read it, and no library is added.
import { A4_PAGE, sidesOf, textWidthOf, type ExportCover, type PageSetup } from "./docx.ts";
import { DESCRIPTION_LEFT, formatOnly } from "./docx-format.ts";
import type { TableLines } from "../../domain/index.ts";
import { cellPlacesOf, type CellPlace } from "./table-align.ts";
import { drawnLinesOf, gridOf, textsUnder, type DrawnLines } from "./docx-table.ts";
import {
  justifiedBlocks,
  type ExportBlock,
  type ExportModel,
  type ExportRun,
  type ExportStyle,
  type Layout,
} from "./model.ts";
import {
  DEFINITION_PARENTS,
  definitionStylesXml,
  formatProps,
  inches,
  runFormatProps,
  underlineProps,
} from "./odt-format.ts";
import { tableFitOf } from "./table-fit.ts";
import { verifyImage, type ExportImages } from "./image.ts";
import { writeZip, type ZipEntry } from "./zip.ts";
import { xmlEscape } from "./xml.ts";
import { markShapes, type CutSides } from "./image-marks.ts";
import { markXml, type MarkStyles } from "./odt-marks.ts";

export const ODT_TYPE = "application/vnd.oasis.opendocument.text";

type TableBlock = Extract<ExportBlock, { kind: "table" }>;
type ImageBlock = Extract<ExportBlock, { kind: "image" }>;
type Numbered = Pick<ExportBlock, "anchor" | "seq">;

const NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" office:version="1.2"';
const HEAD = '<?xml version="1.0" encoding="UTF-8"?>';
const STRIPE_FILL = "#f2f2f2";
const PIXELS_PER_INCH = 96;

/** Characters outside the ODF text model: a run of spaces, a tab and a line feed have elements. */
function textParts(text: string): string {
  return xmlEscape(text)
    .split(/(\n|\t| {2,})/)
    .map((part) =>
      part === "\n"
        ? "<text:line-break/>"
        : part === "\t"
          ? "<text:tab/>"
          : / {2,}/.test(part)
            ? `<text:s text:c="${part.length}"/>`
            : part,
    )
    .join("");
}

/** Automatic styles are numbered by first use, so equal input names them equally. */
class StyleBook {
  private readonly styles = new Map<string, { name: string; xml: string }>();
  private readonly prefix: string;
  constructor(prefix: string) {
    this.prefix = prefix;
  }
  get(key: string, build: (name: string) => string): string {
    const known = this.styles.get(key);
    if (known !== undefined) return known.name;
    const name = `${this.prefix}${this.styles.size + 1}`;
    this.styles.set(key, { name, xml: build(name) });
    return name;
  }
  xml(): string {
    return [...this.styles.values()].map((s) => s.xml).join("");
  }
}

type Context = {
  readonly text: StyleBook;
  readonly paragraphs: StyleBook;
  readonly cells: StyleBook;
  readonly tables: StyleBook;
  readonly columns: StyleBook;
  readonly rows: StyleBook;
  readonly frames: StyleBook;
  readonly images: { name: string; bytes: Uint8Array; type: "png" | "jpeg" }[];
  /** v5: the bookmarks this work prints; a reference to any other target stays plain text. */
  readonly anchors: ReadonlySet<string>;
  tableCount: number;
  imageCount: number;
};

function textProps(r: ExportRun): string {
  const lang = r.language?.split("-") ?? [];
  return (
    (r.bold ? ' fo:font-weight="bold" style:font-weight-asian="bold"' : "") +
    (r.italic ? ' fo:font-style="italic" style:font-style-asian="italic"' : "") +
    (r.strike
      ? ' style:text-line-through-style="solid" style:text-line-through-type="single"'
      : "") +
    (r.superscript ? ' style:text-position="super 58%"' : "") +
    (r.subscript ? ' style:text-position="sub 58%"' : "") +
    (r.highlight ? ` fo:background-color="${xmlEscape(r.highlight)}"` : "") +
    (lang[0]
      ? ` fo:language="${xmlEscape(lang[0])}"${lang[1] ? ` fo:country="${xmlEscape(lang[1])}"` : ""}`
      : "") +
    runFormatProps(r) +
    underlineProps(r)
  );
}

function runStyle(ctx: Context, r: ExportRun): string | undefined {
  const props = textProps(r);
  if (props === "") return undefined;
  return ctx.text.get(
    props,
    (name) =>
      `<style:style style:name="${name}" style:family="text"><style:text-properties${props}/></style:style>`,
  );
}

/** v5: the number a cross reference points to, as a hidden bookmark over the printed text. */
const bookmark = (anchor: string | undefined, inner: string): string =>
  anchor === undefined
    ? inner
    : `<text:bookmark-start text:name="${anchor}"/>${inner}<text:bookmark-end text:name="${anchor}"/>`;

/** "Tablica 1" under its bookmark, then the rest of the caption or of the label. */
function numbered(ctx: Context, b: Numbered, text: string, bold = false): string {
  if (b.anchor === undefined || b.seq === undefined) return span(ctx, plainRun(text, bold));
  const head = `${b.seq.label} ${b.seq.number}`;
  const rest = text.slice(head.length);
  return (
    bookmark(b.anchor, span(ctx, plainRun(head, bold))) +
    (rest === "" ? "" : span(ctx, plainRun(rest, bold)))
  );
}

function span(ctx: Context, r: ExportRun): string {
  const style = runStyle(ctx, r);
  const text = textParts(r.text);
  const body =
    r.ref !== undefined && ctx.anchors.has(r.ref)
      ? `<text:bookmark-ref text:reference-format="text" text:ref-name="${r.ref}">${text}</text:bookmark-ref>`
      : text;
  return style === undefined ? body : `<text:span text:style-name="${style}">${body}</text:span>`;
}

function runs(ctx: Context, items: readonly ExportRun[], inNote = false): string {
  return items
    .map((r) => {
      if (r.footnote !== undefined && !inNote) return note(ctx, r.footnote);
      const inner = span(ctx, r);
      return r.href === undefined
        ? inner
        : `<text:a xlink:type="simple" xlink:href="${xmlEscape(r.href)}">${inner}</text:a>`;
    })
    .join("");
}

/** A footnote (document v4 §3.3) as an ODF note: the reference in the text, the note in its body. */
function note(ctx: Context, footnote: NonNullable<ExportRun["footnote"]>): string {
  return (
    `<text:note text:id="ftn${footnote.number}" text:note-class="footnote">` +
    `<text:note-citation>${footnote.number}</text:note-citation><text:note-body>` +
    `<text:p text:style-name="Footnote">${runs(ctx, footnote.runs, true)}</text:p>` +
    "</text:note-body></text:note>"
  );
}

type ParagraphOptions = {
  /** The page style this paragraph starts, so a change of orientation starts a page. */
  readonly master?: string;
  readonly breakBefore?: boolean;
  /** The paragraph turns off the page break of its style, unless it starts a page anyway. */
  readonly noBreak?: boolean;
  readonly props?: string;
  readonly parent?: string;
};

function paragraphStyle(ctx: Context, o: ParagraphOptions): string | undefined {
  const { master, breakBefore, noBreak, parent } = o;
  const auto = noBreak && !breakBefore && master === undefined ? ' fo:break-before="auto"' : "";
  const props = auto === "" ? o.props : auto + (o.props ?? "");
  if (master === undefined && !breakBefore && props === undefined) return parent;
  const key = JSON.stringify([parent ?? "", master ?? "", breakBefore ?? false, props ?? ""]);
  return ctx.paragraphs.get(
    key,
    (name) =>
      `<style:style style:name="${name}" style:family="paragraph"${parent ? ` style:parent-style-name="${parent}"` : ""}${master ? ` style:master-page-name="${master}"` : ""}>` +
      `<style:paragraph-properties${breakBefore ? ' fo:break-before="page"' : ""}${props ?? ""}/></style:style>`,
  );
}

const TEXT_ALIGN = { left: "start", center: "center", right: "end", justify: "justify" } as const;

/** v5: the indent (one step is 360 twips), the alignment and the format, as in the DOCX. */
function layoutProps(layout: Layout = {}): ParagraphOptions {
  const { align, definition, format, indent, style } = layout;
  const left =
    indent === undefined
      ? undefined
      : 360 * indent + (definition === "description" ? DESCRIPTION_LEFT : 0);
  const props =
    formatProps(format, left === undefined ? {} : { left }, style?.layout.format?.border) +
    (align !== undefined ? ` fo:text-align="${TEXT_ALIGN[align]}"` : "");
  return {
    ...(props === "" ? {} : { props }),
    ...(definition ? { parent: DEFINITION_PARENTS[definition] } : {}),
    ...(style ? { parent: style.key } : {}),
    // Only a style of the student can have a break this paragraph turns off.
    ...(style?.layout.format?.pageBreakBefore && format?.pageBreakBefore === false
      ? { noBreak: true }
      : {}),
    ...pageBreak(format),
  };
}

const pageBreak = (format: Layout["format"]): Pick<ParagraphOptions, "breakBefore"> =>
  format?.pageBreakBefore ? { breakBefore: true } : {};

function para(ctx: Context, inner: string, o: ParagraphOptions = {}): string {
  const style = paragraphStyle(ctx, o);
  return `<text:p${style ? ` text:style-name="${style}"` : ""}>${inner}</text:p>`;
}

/** A heading is a `text:h` with its outline level, so readers and tables of contents find it. */
function heading(ctx: Context, inner: string, level: number, lead: ParagraphOptions): string {
  const style = paragraphStyle(ctx, { ...lead, parent: `Heading_20_${level}` });
  return `<text:h text:style-name="${style}" text:outline-level="${level}">${inner}</text:h>`;
}

const plainRun = (text: string, bold = false): ExportRun => ({
  text,
  bold,
  italic: false,
  superscript: false,
  subscript: false,
});

/** The first paragraph of a block carries the page style or the page break it needs. */
type Lead = { master?: string; breakBefore?: boolean };

function tableCell(
  ctx: Context,
  b: TableBlock,
  r: number,
  c: number,
  inHeader: boolean,
  bodyIndex: number,
  fills: ReadonlyMap<string, string>,
  drawn: DrawnLines,
  { horizontal, vertical }: CellPlace,
): string {
  const merge = b.merges.find(
    (m) => r >= m.row && r < m.row + m.rowSpan && c >= m.column && c < m.column + m.columnSpan,
  );
  if (merge !== undefined && (r !== merge.row || c !== merge.column)) {
    return "<table:covered-table-cell/>";
  }
  const fill =
    fills.get(`${r},${c}`) ??
    (inHeader ? b.headerFill : undefined) ??
    (b.stripes && !inHeader && bodyIndex % 2 === 1 ? STRIPE_FILL : undefined);
  // TABLICA-WORD-SRV: of the three lines (table-lines.ts) each belongs to the cells it touches. An
  // area that starts in the heading row and goes on below it has no line in the middle.
  const rowSpan = merge?.rowSpan ?? 1;
  const lines = [
    ...(r === 0 ? ["top"] : []),
    ...(drawn === "noVertical" || (inHeader && rowSpan === 1) || r + rowSpan === b.rows.length
      ? ["bottom"]
      : []),
  ];
  const border =
    drawn === "grid"
      ? ' fo:border="0.5pt solid #000000"'
      : ` fo:border="none"${lines.map((side) => ` fo:border-${side}="0.5pt solid #000000"`).join("")}`;
  const upright =
    vertical === "top"
      ? ""
      : ` style:vertical-align="${vertical === "center" ? "middle" : "bottom"}"`;
  const style = ctx.cells.get(
    `${fill ?? ""}${border}${upright}`,
    (name) =>
      `<style:style style:name="${name}" style:family="table-cell"><style:table-cell-properties fo:padding="0.04in" ${border.trimStart()}${fill ? ` fo:background-color="${xmlEscape(fill)}"` : ""}${upright}/></style:style>`,
  );
  const spans =
    merge === undefined
      ? ""
      : (merge.columnSpan > 1 ? ` table:number-columns-spanned="${merge.columnSpan}"` : "") +
        (merge.rowSpan > 1 ? ` table:number-rows-spanned="${merge.rowSpan}"` : "");
  const text = b.rows[r]?.[c] ?? "";
  const inner = para(
    ctx,
    span(ctx, plainRun(text, inHeader)),
    horizontal === "left" ? {} : layoutProps({ align: horizontal }),
  );
  return `<table:table-cell table:style-name="${style}"${spans} office:value-type="string">${inner}</table:table-cell>`;
}

/** The caption of a table or a picture; `keep`: something of the same block follows it. */
const captionXml = (ctx: Context, b: TableBlock | ImageBlock, keep: boolean, lead: Lead = {}) =>
  para(ctx, numbered(ctx, b, b.caption), {
    ...lead,
    parent: "Caption",
    ...(keep ? { props: ' fo:keep-with-next="always"' } : {}),
  });

/** The longest table that stays whole with the caption below it. */
const KEPT_ROWS = 10;

/**
 * Table: equal columns or the widths of the document (v5), merged areas, fills and stripes, the lines. The caption is above, or
 * below where the faculty asks for it (NATPIS-SRV); the source is last.
 */
function tableXml(
  ctx: Context,
  b: TableBlock,
  widthTwips: number,
  lead: Lead,
  page: PageSetup,
): string {
  const captionBelow = page.captions?.table === "below";
  const lines = drawnLinesOf(b, page);
  const under = textsUnder(b);
  const columns = b.rows[0]?.length ?? 1;
  const fills = new Map(b.cellFills.map((f) => [`${f.row},${f.column}`, f.color]));
  ctx.tableCount += 1;
  const grid = gridOf(b, columns, widthTwips);
  const width = grid.reduce((all, column) => all + column, 0);
  const fit = tableFitOf(b, grid, page);
  // A taller table kept whole would leave its caption alone on the page before.
  const whole = page.tableWhole === true && fit.table;
  const columnXml = (column: number, repeated: number) => {
    const style = ctx.columns.get(
      String(column),
      (name) =>
        `<style:style style:name="${name}" style:family="table-column"><style:table-column-properties style:column-width="${inches(column)}"/></style:style>`,
    );
    return `<table:table-column table:style-name="${style}" table:number-columns-repeated="${repeated}"/>`;
  };
  // With no caption above it the table itself starts the page. A short one, and one kept whole, stays
  // with the caption below. LibreOffice then moves the whole table to the next page, so a longer one
  // breaks over the pages as in the DOCX; there is no way to keep only its last row with the caption.
  const own = captionBelow ? lead : {};
  const withNext = captionBelow ? whole || b.rows.length <= KEPT_ROWS : whole && under.length > 0;
  const flow =
    (own.breakBefore ? ' fo:break-before="page"' : "") +
    (withNext ? ' fo:keep-with-next="always"' : "") +
    (whole ? ' style:may-break-between-rows="false"' : "");
  const tableStyle = ctx.tables.get(
    `${width} ${own.master ?? ""}${flow}${b.align ?? ""}`,
    (name) =>
      `<style:style style:name="${name}" style:family="table"${own.master ? ` style:master-page-name="${own.master}"` : ""}><style:table-properties style:width="${inches(width)}" table:align="${b.align ?? "left"}"${flow}/></style:style>`,
  );
  // A row stays whole on a page, unless one may be taller than a page (table-fit.ts).
  const keep = fit.rows ? "always" : "auto";
  const placeOf = cellPlacesOf(b);
  const rows = b.rows
    .map((_row, r) => {
      const inHeader = b.header && r === 0;
      const bodyIndex = r - (b.header ? 1 : 0);
      const cells = Array.from({ length: columns }, (_, c) =>
        tableCell(ctx, b, r, c, inHeader, bodyIndex, fills, lines, placeOf(r, c)),
      ).join("");
      const minHeight = b.rowHeights?.[r] ?? 0;
      const height = minHeight > 0 ? ` style:min-row-height="${minHeight}pt"` : "";
      const style = ctx.rows.get(
        `${keep}${height}`,
        (name) =>
          `<style:style style:name="${name}" style:family="table-row"><style:table-row-properties${height} fo:keep-together="${keep}"/></style:style>`,
      );
      return {
        inHeader,
        xml: `<table:table-row table:style-name="${style}">${cells}</table:table-row>`,
      };
    })
    .reduce(
      (acc, row) =>
        row.inHeader ? { ...acc, head: acc.head + row.xml } : { ...acc, body: acc.body + row.xml },
      { head: "", body: "" },
    );
  return (
    (captionBelow ? "" : captionXml(ctx, b, true, lead)) +
    `<table:table table:name="Table${ctx.tableCount}" table:style-name="${tableStyle}">` +
    (b.columnWidths
      ? grid.map((column) => columnXml(column, 1)).join("")
      : columnXml(grid[0] ?? width, columns)) +
    (rows.head === "" ? "" : `<table:table-header-rows>${rows.head}</table:table-header-rows>`) +
    rows.body +
    "</table:table>" +
    (captionBelow ? captionXml(ctx, b, under.length > 0) : "") +
    under
      .map((text, i) =>
        para(ctx, span(ctx, plainRun(text)), {
          parent: "Caption",
          ...(i < under.length - 1 ? { props: ' fo:keep-with-next="always"' } : {}),
        }),
      )
      .join("") +
    (under.length > 0 || captionBelow ? "" : para(ctx, ""))
  );
}

/**
 * Image: the picture cropped and sized as a share of the text width, its caption below, or above
 * where the faculty asks for it (NATPIS-SRV), and the source last. A missing or mismatching attachment prints the "unavailable" line instead.
 */
function imageXml(
  ctx: Context,
  b: ImageBlock,
  images: ExportImages | undefined,
  widthTwips: number,
  lead: Lead,
  captionAbove: boolean,
): string {
  const head = captionAbove ? captionXml(ctx, b, true, lead) : "";
  const own = captionAbove ? {} : lead;
  const tail =
    (captionAbove ? "" : captionXml(ctx, b, b.source !== undefined)) +
    (b.source ? para(ctx, span(ctx, plainRun(b.source)), { parent: "Caption" }) : "");
  const image = verifyImage(images, b.attachmentId, b.attachmentSha256);
  if (image === null) {
    return (
      head + para(ctx, span(ctx, plainRun(b.unavailable)), { ...own, parent: "Caption" }) + tail
    );
  }
  const crop = b.crop ?? { left: 0, right: 0, top: 0, bottom: 0 };
  const shownW = image.width * (1 - (crop.left + crop.right) / 100);
  const shownH = image.height * (1 - (crop.top + crop.bottom) / 100);
  const cx = Math.round((widthTwips * b.widthPercent) / 100);
  const cy = Math.max(1, Math.round((cx * shownH) / shownW));
  ctx.imageCount += 1;
  const n = ctx.imageCount;
  const file = `image${n}.${image.type === "png" ? "png" : "jpg"}`;
  ctx.images.push({ name: file, bytes: image.bytes, type: image.type });
  // Crop is measured on the picture at its own size, taken as 96 pixels to the inch (open item).
  const inch = (pixels: number, percent: number) =>
    `${((pixels * percent) / 100 / PIXELS_PER_INCH).toFixed(4)}in`;
  const clipOf = (cut: CutSides): string =>
    cut.left + cut.right + cut.top + cut.bottom === 0
      ? ""
      : ` fo:clip="rect(${inch(image.height, cut.top)}, ${inch(image.width, cut.right)}, ${inch(image.height, cut.bottom)}, ${inch(image.width, cut.left)})"`;
  const clip = clipOf(crop);
  // A paragraph anchor lets later lines run alongside the picture. Include placement in
  // the style key: the same crop can appear on either side or inline in one document.
  const placement = b.wrapText
    ? `style:wrap="${b.wrapText}" style:horizontal-pos="${b.align === "left" ? "left" : "right"}" style:horizontal-rel="paragraph" style:vertical-pos="top" style:vertical-rel="paragraph" fo:margin-${b.wrapText}="0.125in"`
    : 'style:wrap="none" style:vertical-pos="top" style:vertical-rel="baseline" fo:margin="0in"';
  const graphic = (properties: string): string =>
    ctx.frames.get(
      properties,
      (name) =>
        `<style:style style:name="${name}" style:family="graphic"><style:graphic-properties ${properties}/></style:style>`,
    );
  const PLAIN = 'fo:border="none" style:mirror="none"';
  const align = b.align === "center" ? "center" : b.align === "right" ? "end" : "start";
  const source = `<draw:image xlink:href="Pictures/${file}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>`;
  const words = `<svg:title>${xmlEscape(b.caption)}</svg:title>${b.alt === undefined ? "" : `<svg:desc>${xmlEscape(b.alt)}</svg:desc>`}`;
  const anchor = `draw:name="Image ${n}" text:anchor-type="${b.wrapText ? "paragraph" : "as-char"}"`;
  const size = `svg:width="${inches(cx)}" svg:height="${inches(cy)}"`;
  const marks = markShapes(b.annotations ?? [], b.scale, { width: cx, height: cy, crop });
  const styles: MarkStyles = {
    graphic,
    text: (points, color, bold) => ({
      paragraph: ctx.paragraphs.get(
        "mark",
        (name) =>
          `<style:style style:name="${name}" style:family="paragraph"><style:paragraph-properties fo:text-align="center" fo:margin-top="0in" fo:margin-bottom="0in" fo:line-height="100%"/></style:style>`,
      ),
      run: ctx.text.get(
        `mark ${points} ${color} ${bold}`,
        (name) =>
          `<style:style style:name="${name}" style:family="text"><style:text-properties fo:font-size="${points / 20}pt" fo:color="#${color}"${bold ? ' fo:font-weight="bold"' : ""}/></style:style>`,
      ),
    }),
    escaped: textParts,
    picture: (cut, place) =>
      `<draw:frame draw:style-name="${graphic(PLAIN + clipOf(cut))}" ${place}>${source}</draw:frame>`,
  };
  const frame =
    marks.length === 0
      ? `<draw:frame draw:style-name="${graphic(`${placement} ${PLAIN}${clip}`)}" ${anchor} ${size}>${source}${words}</draw:frame>`
      : `<draw:g draw:style-name="${graphic(placement)}" ${anchor}>${words}` +
        styles.picture(crop, `svg:x="0in" svg:y="0in" ${size}`) +
        marks.map((mark) => markXml(mark, styles)).join("") +
        "</draw:g>";
  return (
    head +
    para(ctx, frame, { ...own, props: ` fo:text-align="${align}" fo:keep-with-next="always"` }) +
    tail
  );
}

function block(ctx: Context, b: ExportBlock, lead: Lead): string {
  switch (b.kind) {
    case "heading":
      return heading(
        ctx,
        (b.unnumbered
          ? ""
          : b.anchor === undefined
            ? span(ctx, plainRun(`${b.number} `))
            : `${bookmark(b.anchor, span(ctx, plainRun(b.number)))} `) + runs(ctx, b.runs),
        b.level,
        { ...lead, ...layoutProps(formatOnly(b)) },
      );
    case "paragraph":
      return para(ctx, runs(ctx, b.runs), { ...lead, ...layoutProps(b) });
    case "bullet":
    case "ordered":
      // Each level (v4 §2.3) indents one more step of 360 twips, as Word's lists.
      return para(ctx, span(ctx, plainRun(`${b.marker} `)) + runs(ctx, b.runs), {
        ...lead,
        ...pageBreak(b.format),
        props: formatProps(b.format, { left: 567 + 360 * b.level, first: -283 }),
      });
    case "quote":
      return para(ctx, runs(ctx, b.runs), {
        ...lead,
        ...pageBreak(b.format),
        props: ` fo:margin-left="${inches(709)}" fo:margin-right="${inches(709)}"${formatProps(b.format)}`,
      });
    case "code":
      return (
        b.lines
          .map((line, i) =>
            para(ctx, textParts(line), {
              ...(i === 0 ? lead : {}),
              parent: "Preformatted_20_Text",
            }),
          )
          .join("") + para(ctx, numbered(ctx, b, b.caption), { parent: "Caption" })
      );
    case "box":
      return (
        para(ctx, numbered(ctx, b, b.label, true), {
          ...lead,
          props: ' fo:border-top="0.5pt solid #808080" fo:padding-top="0.04in"',
        }) +
        b.paragraphs.map((p, i) => para(ctx, runs(ctx, p), layoutProps(b.layouts?.[i]))).join("")
      );
    case "formula":
      // The TeX is printed as text with its number, as the DOCX does (open item: typeset formula).
      return para(
        ctx,
        `${textParts(b.tex)}<text:tab/>${bookmark(b.anchor, textParts(`(${b.number})`))}`,
        {
          ...lead,
          props: ' fo:text-align="center"',
        },
      );
    case "pageBreak":
      return para(ctx, "", { breakBefore: true });
    case "table":
    case "image":
      // Written by renderOdt, which knows the text width and the attachments.
      return "";
  }
}

function coverXml(ctx: Context, cover: ExportCover, title: string): string {
  const lines = [
    cover.institution,
    cover.unit,
    cover.study ?? "",
    "",
    title,
    cover.workType,
    "",
    cover.student,
    cover.mentor,
    "",
    [cover.place, cover.date].filter(Boolean).join(", "),
  ];
  return lines
    .map((line, i) =>
      para(ctx, span(ctx, plainRun(line)), {
        ...(i === 4 ? { parent: "Title" } : {}),
        props: ' fo:text-align="center"',
      }),
    )
    .join("");
}

const isLandscape = (b: ExportBlock): boolean =>
  (b.kind === "table" || b.kind === "image") && b.landscape;

function pageLayout(name: string, page: PageSetup, landscape: boolean): string {
  const [w, h] = landscape
    ? [page.heightTwips, page.widthTwips]
    : [page.widthTwips, page.heightTwips];
  const s = sidesOf(page);
  // As in the DOCX: a landscape page is the portrait page turned.
  const [top, right, bottom, left] = landscape
    ? [s.left, s.top, s.right, s.bottom]
    : [s.top, s.right, s.bottom, s.left];
  return `<style:page-layout style:name="${name}"><style:page-layout-properties fo:page-width="${inches(w)}" fo:page-height="${inches(h)}" style:print-orientation="${landscape ? "landscape" : "portrait"}" fo:margin-top="${inches(top)}" fo:margin-bottom="${inches(bottom)}" fo:margin-left="${inches(left)}" fo:margin-right="${inches(right)}"/></style:page-layout>`;
}

/** v5 §2.24: the student's own styles as named styles, as in the DOCX. */
const ownStylesXml = (styles: readonly ExportStyle[] = []): string =>
  styles
    .map(({ key, name, layout, run }) => {
      const { props = "", breakBefore } = layoutProps(layout);
      const paragraph = `${breakBefore ? ' fo:break-before="page"' : ""}${props}`;
      const text = textProps(run);
      return `<style:style style:name="${key}" style:display-name="${xmlEscape(name)}" style:family="paragraph" style:parent-style-name="Standard">${paragraph ? `<style:paragraph-properties${paragraph}/>` : ""}${text ? `<style:text-properties${text}/>` : ""}</style:style>`;
    })
    .join("");

/**
 * ED-PAPIR-WORD-SRV: the faculty's body text as the paragraph default (font, size, proportional
 * line height, 6 pt after), as w:docDefaults in the DOCX; nothing without it (byte-equal).
 */
function textDefaults(page: PageSetup): { face: string; style: string } {
  const t = page.text;
  if (t === undefined) return { face: "", style: "" };
  const font = xmlEscape(t.font);
  // Courier New is always declared (preformatted text); a faculty font of that name reuses it.
  const face =
    t.font === "Courier New"
      ? ""
      : `<style:font-face style:name="${font}" svg:font-family="&apos;${font}&apos;"/>`;
  const fontProps = ` style:font-name="${font}" fo:font-family="&apos;${font}&apos;"`;
  const style = `<style:default-style style:family="paragraph"><style:paragraph-properties fo:line-height="${Math.round((t.line / 240) * 100)}%" fo:margin-bottom="0.0833in"/><style:text-properties${fontProps} fo:font-size="${t.halfPoints / 2}pt"/></style:default-style>`;
  return { face, style };
}

function stylesXml(page: PageSetup, named: string): string {
  const defaults = textDefaults(page);
  const heading = (n: number) =>
    `<style:style style:name="Heading_20_${n}" style:display-name="Heading ${n}" style:family="paragraph" style:parent-style-name="Standard" style:next-style-name="Standard"><style:paragraph-properties fo:keep-with-next="always"/><style:text-properties fo:font-size="${(36 - n * 4) / 2}pt" fo:font-weight="bold"/></style:style>`;
  return (
    `${HEAD}<office:document-styles ${NS}>` +
    '<office:font-face-decls><style:font-face style:name="Courier New" svg:font-family="&apos;Courier New&apos;" style:font-family-generic="modern" style:font-pitch="fixed"/>' +
    defaults.face +
    "</office:font-face-decls>" +
    `<office:styles>${defaults.style}<style:style style:name="Standard" style:family="paragraph" style:class="text"/>` +
    '<style:style style:name="Title" style:family="paragraph" style:parent-style-name="Standard"><style:text-properties fo:font-size="20pt" fo:font-weight="bold"/></style:style>' +
    [1, 2, 3].map(heading).join("") +
    '<style:style style:name="Caption" style:family="paragraph" style:parent-style-name="Standard" style:class="extra"><style:text-properties fo:font-size="10pt" fo:font-style="italic"/></style:style>' +
    '<style:style style:name="Footnote" style:family="paragraph" style:parent-style-name="Standard" style:class="extra"><style:text-properties fo:font-size="10pt"/></style:style>' +
    '<style:style style:name="Preformatted_20_Text" style:display-name="Preformatted Text" style:family="paragraph" style:parent-style-name="Standard" style:class="html"><style:paragraph-properties fo:background-color="#f2f2f2"/><style:text-properties style:font-name="Courier New" fo:font-family="&apos;Courier New&apos;"/></style:style>' +
    named +
    "</office:styles>" +
    `<office:automatic-styles>${pageLayout("pmPortrait", page, false)}${pageLayout("pmLandscape", page, true)}</office:automatic-styles>` +
    '<office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pmPortrait"/><style:master-page style:name="Landscape" style:page-layout-name="pmLandscape"/></office:master-styles>' +
    "</office:document-styles>"
  );
}

/** The bookmarks the blocks print: one over the number of a heading or of a caption. */
const printedAnchors = (blocks: readonly ExportBlock[]): ReadonlySet<string> =>
  new Set(
    blocks.flatMap((b) =>
      b.anchor !== undefined && (b.kind === "heading" ? !b.unnumbered : b.seq !== undefined)
        ? [b.anchor]
        : [],
    ),
  );

/**
 * `images` holds the stored bytes of the attachments of this work. An image is printed only
 * when its bytes match the hash in the document; otherwise its place says it is unavailable.
 */
export function renderOdt(
  model: ExportModel,
  cover: ExportCover,
  page: PageSetup = A4_PAGE,
  images?: ExportImages,
): Uint8Array {
  const ctx: Context = {
    text: new StyleBook("T"),
    paragraphs: new StyleBook("P"),
    cells: new StyleBook("C"),
    tables: new StyleBook("Tbl"),
    columns: new StyleBook("Col"),
    rows: new StyleBook("Row"),
    frames: new StyleBook("Fr"),
    images: [],
    anchors: printedAnchors(model.blocks),
    tableCount: 0,
    imageCount: 0,
  };
  const body: string[] = [coverXml(ctx, cover, model.title)];
  let landscape = false;
  let first = true;
  for (const b of justifiedBlocks(model.blocks, page.justified)) {
    // A change of orientation starts a page in the page style of the new orientation;
    // otherwise the first block after the cover starts on its own page.
    const lead: Lead =
      isLandscape(b) !== landscape
        ? { master: isLandscape(b) ? "Landscape" : "Standard" }
        : first
          ? { breakBefore: true }
          : {};
    landscape = isLandscape(b);
    first = false;
    const width = textWidthOf(page, landscape);
    body.push(
      b.kind === "table"
        ? tableXml(ctx, b, width, lead, page)
        : b.kind === "image"
          ? imageXml(ctx, b, images, width, lead, page.captions?.figure === "above")
          : block(ctx, b, lead),
    );
  }
  const media = ctx.images;
  const content =
    `${HEAD}<office:document-content ${NS}>` +
    '<office:font-face-decls><style:font-face style:name="Courier New" svg:font-family="&apos;Courier New&apos;" style:font-family-generic="modern" style:font-pitch="fixed"/></office:font-face-decls>' +
    `<office:automatic-styles>${ctx.text.xml()}${ctx.paragraphs.xml()}${ctx.tables.xml()}${ctx.columns.xml()}${ctx.rows.xml()}${ctx.cells.xml()}${ctx.frames.xml()}</office:automatic-styles>` +
    `<office:body><office:text>${body.join("")}</office:text></office:body></office:document-content>`;
  const manifest =
    `${HEAD}<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.2">` +
    `<manifest:file-entry manifest:full-path="/" manifest:version="1.2" manifest:media-type="${ODT_TYPE}"/>` +
    '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>' +
    '<manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>' +
    '<manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/>' +
    media
      .map(
        (m) =>
          `<manifest:file-entry manifest:full-path="Pictures/${m.name}" manifest:media-type="image/${m.type}"/>`,
      )
      .join("") +
    "</manifest:manifest>";
  // No creation time: the bytes depend on the document only.
  const meta = `${HEAD}<office:document-meta ${NS}><office:meta><dc:title>${xmlEscape(model.title)}</dc:title></office:meta></office:document-meta>`;
  const enc = new TextEncoder();
  // The mimetype entry comes first and is stored, so the file is recognised by its first bytes.
  const entries: [string, Uint8Array][] = [
    ["mimetype", enc.encode(ODT_TYPE)],
    ["META-INF/manifest.xml", enc.encode(manifest)],
    ["meta.xml", enc.encode(meta)],
    [
      "styles.xml",
      enc.encode(stylesXml(page, definitionStylesXml(model.blocks) + ownStylesXml(model.styles))),
    ],
    ["content.xml", enc.encode(content)],
    ...media.map((m): [string, Uint8Array] => [`Pictures/${m.name}`, m.bytes]),
  ];
  return writeZip(entries.map(([name, data]): ZipEntry => ({ name, data })));
}
