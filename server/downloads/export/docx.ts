// DOCX writer for an export model: cover page, then the blocks of the work.
import type { ExportImageBlock } from "./model.ts";
import type { PageSetup } from "../../domain/index.ts";
import { commentedBlock, commentedWork, commentEdge, commentParts } from "./docx-comments.ts";
import { abbreviationPage, abbreviationTable, type AbbreviationList } from "./abbreviation-list.ts";
import { ownHeading, wordEntryMark, wordList, type CaptionList } from "./caption-lists.ts";
import {
  closeSection,
  footerXml,
  pagedBody,
  sectionSheet,
  sectionXml,
  textWidth,
} from "./docx-pages.ts";
import { sectionParts, sectionPlan, type SectionPlan } from "./docx-sections.ts";
import { indexField, xeField, type IndexWords } from "./index-terms.ts";
import { createNumbering } from "./numbering-v5.ts";
import {
  definitionStyles,
  formatOnly,
  ownStyles,
  RULE_STYLE,
  ruleStyle,
  paragraphProperties,
  runFormat,
  underlineOf,
} from "./docx-format.ts";
import {
  justifiedBlocks,
  lineOf,
  type ExportBlock,
  type ExportModel,
  type ExportRun,
} from "./model.ts";
import { writeZip, type ZipEntry } from "./zip.ts";
import {
  imageGroupXml,
  imageXml,
  tableXml,
  type ImageCache,
  type ImagePart,
} from "./docx-table.ts";
import type { ExportImages } from "./image.ts";
import type { Sheet } from "./table-fit.ts";
import { xmlEscape } from "./xml.ts";
import { MATH_NS, texToOmml } from "./omml.ts";
import { workBudget, type WorkBudget } from "./tex-limit.ts";
import {
  bookmark,
  fieldInstruction,
  headingNumber,
  namedText,
  noteField,
  numberedText,
  pageField,
  refField,
  seqField,
  v5Styles,
  withoutDanglingRefs,
  continuedSequences,
  outsideChapter,
  type PageFallback,
} from "./docx-fields.ts";

export { xmlEscape };

const PACKAGE = "http://schemas.openxmlformats.org/package/2006";

/** Facts of the cover page; derived by the caller from the work, task and rules profile (§7). */
export type ExportCover = {
  readonly institution: string;
  readonly unit: string;
  readonly workType: string;
  readonly student: string;
  readonly mentor: string;
  readonly study?: string;
  readonly place?: string;
  readonly date?: string;
};

/** From the faculty rules profile; the document never carries page shape (§7). */
export type { PageSetup };
export const A4_PAGE: PageSetup = { widthTwips: 11906, heightTwips: 16838, marginTwips: 1418 };

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

type Links = string[];
/** The notes of `word/footnotes.xml` and the targets of their links (own part, own relationships). */
type Notes = {
  xml: string[];
  links: Links;
  styled: boolean;
  formulas: WorkBudget;
  /** For the DOCX a converter turns into a PDF (texToOmml). */
  aligns?: "matrix";
  /** The macros of the work (v5 §2.27). */
  macros?: ExportModel["macros"];
  headingNumbers?: number;
  /** Set for one chapter: its references with a page, should the target be outside the file. */
  pageFallbacks?: PageFallback[];
  /** The text of each appendix a list collects, by the bookmark of its heading. */
  appendixMarks?: ReadonlyMap<string, string>;
  index?: IndexWords;
};

/** Word represents discretionary and non-breaking hyphens as run children, like breaks and tabs. */
function textParts(text: string): string {
  return text
    .split(/([\n\t\u00ad\u2011])/)
    .map((part) => {
      switch (part) {
        case "\n":
          return "<w:br/>";
        case "\t":
          return "<w:tab/>";
        case "­": // U+00AD
          return "<w:softHyphen/>";
        case "‑": // U+2011
          return "<w:noBreakHyphen/>";
        case "":
          return "";
        default:
          return `<w:t xml:space="preserve">${xmlEscape(part)}</w:t>`;
      }
    })
    .join("");
}

function run(r: ExportRun): string {
  const props =
    (r.bold ? "<w:b/>" : "") +
    (r.italic ? "<w:i/>" : "") +
    (r.strike ? "<w:strike/>" : "") +
    runFormat(r) +
    (r.superscript ? '<w:vertAlign w:val="superscript"/>' : "") +
    (r.subscript ? '<w:vertAlign w:val="subscript"/>' : "") +
    (r.highlight ? `<w:shd w:val="clear" w:color="auto" w:fill="${r.highlight.slice(1)}"/>` : "") +
    (r.language ? `<w:lang w:val="${xmlEscape(r.language)}"/>` : "") +
    underlineOf(r);
  return `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}${textParts(r.text)}</w:r>`;
}

/** A cross reference: the page, the number of a footnote, or the name or number of a block. */
function reference(r: ExportRun, anchor: string, notes: Notes): string {
  if (r.page !== undefined) {
    const paged = run({ ...r, text: `${r.page} ` }) + pageField(anchor, run({ ...r, text: "?" }));
    notes.pageFallbacks?.push([anchor, paged, run(r)]);
    return paged;
  }
  return (r.noteRef === undefined ? refField : noteField)(anchor, run(r));
}

const equation = (tex: string, notes: Notes): string | null =>
  texToOmml(tex, false, { work: notes.formulas }, notes.aligns, notes.macros);

function runs(items: readonly ExportRun[], links: Links, notes: Notes, inNote = false): string {
  const entryOf = (r: ExportRun | undefined) => r?.index && JSON.stringify(r.index);
  // The XE field follows the last run of a marked occurrence; the edge of a comment ends none.
  const marker = (r: ExportRun, i: number) =>
    r.index &&
    notes.index &&
    entryOf(r) !== entryOf(items.slice(i + 1).find((next) => next.comments === undefined))
      ? xeField(r.index, notes.index, xmlEscape)
      : "";
  return items
    .map((r, i) => {
      if (r.comments !== undefined) return commentEdge(r.comments);
      const xml = (() => {
        if (r.footnote !== undefined && !inNote) return noteReference(r.footnote, notes);
        // An inline formula is a Word equation; one that cannot be converted stays its LaTeX text.
        if (r.formula !== undefined) {
          return equation(r.formula, notes) ?? run(r);
        }
        // Word counts again; the cached value is what it shows until then.
        if (r.field !== undefined) {
          const instr = xmlEscape(fieldInstruction(r.field, r.fieldAnchor));
          return `<w:fldSimple w:instr=" ${instr} ">${run({ ...r, text: r.text || "1" })}</w:fldSimple>`;
        }
        if (r.ref !== undefined) return reference(r, r.ref, notes);
        if (r.href === undefined) return run(r);
        links.push(r.href);
        return `<w:hyperlink r:id="${inNote ? "rIdF" : "rIdL"}${links.length}">${run(r)}</w:hyperlink>`;
      })();
      return xml + marker(r, i);
    })
    .join("");
}

/**
 * A footnote (document v4 §3.3) as a Word footnote: the reference in the text
 * and the note, with its bold, italic and links, in `word/footnotes.xml`. Ids
 * -1 and 0 are the separators, so the note numbered n has id n.
 */
function noteReference(note: NonNullable<ExportRun["footnote"]>, notes: Notes): string {
  const sup = notes.styled
    ? '<w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr>'
    : '<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>';
  notes.xml.push(
    `<w:footnote w:id="${note.number}"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r>${sup}<w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r>${runs(note.runs, notes.links, notes, true)}</w:p></w:footnote>`,
  );
  return bookmark(note.anchor, `<w:r>${sup}<w:footnoteReference w:id="${note.number}"/></w:r>`);
}

const plain = (text: string, style?: string, jc?: string): string =>
  `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${jc ? `<w:jc w:val="${jc}"/>` : ""}</w:pPr>${run({ text, bold: false, italic: false, superscript: false, subscript: false })}</w:p>`;

/** A highlighted line has a bar and a darker ground, so it shows in black-and-white print too. */
function codeLineProperties(styled: unknown, highlighted: boolean | undefined): string {
  const style = styled ? '<w:pStyle w:val="Code"/>' : "";
  if (highlighted) {
    return `${style}<w:pBdr><w:left w:val="single" w:sz="24" w:space="4" w:color="000000"/></w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="d9d9d9"/>`;
  }
  return styled ? style : '<w:shd w:val="clear" w:color="auto" w:fill="f2f2f2"/>';
}

/** The lines of a code block or of the source of a music block, each a paragraph. */
function codeLines(
  lines: readonly string[],
  styled: Notes["styled"],
  textOf = (line: string) => `<w:t xml:space="preserve">${xmlEscape(line)}</w:t>`,
  highlighted?: ReadonlySet<number>,
): string {
  return lines
    .map(
      (line, i) =>
        `<w:p><w:pPr>${codeLineProperties(styled, highlighted?.has(i + 1))}</w:pPr><w:r>${styled ? "" : '<w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr>'}${textOf(line)}</w:r></w:p>`,
    )
    .join("");
}

function block(
  b: ExportBlock,
  links: Links,
  notes: Notes,
  width: number,
  numbering?: ReturnType<typeof createNumbering>,
): string {
  switch (b.kind) {
    case "heading": {
      const numbered = !b.number;
      const plainRun = (text: string) =>
        run({ text, bold: false, italic: false, superscript: false, subscript: false });
      // "Prilog A": the letter has a bookmark of its own when a reference shows only that.
      const numberRuns = (text: string) => {
        const at = text.lastIndexOf(" ") + 1;
        return b.numberAnchor === undefined
          ? plainRun(text)
          : plainRun(text.slice(0, at)) + bookmark(b.numberAnchor, plainRun(text.slice(at)));
      };
      const typed = numbered
        ? ""
        : b.anchor
          ? bookmark(b.anchor, numberRuns(b.number)) + plainRun(" ")
          : plainRun(`${b.number} `);
      const number =
        typed === "" || notes.headingNumbers === undefined
          ? typed
          : headingNumber(++notes.headingNumbers, typed);
      const marked = b.anchor === undefined ? undefined : notes.appendixMarks?.get(b.anchor);
      const mark = marked === undefined ? "" : wordEntryMark(marked);
      return `<w:p>${paragraphProperties(formatOnly(b), { style: `Heading${b.level}` })}${mark}${number}${bookmark(b.chapterAnchor, bookmark(b.headingAnchor, runs(b.runs, links, notes)))}</w:p>`;
    }
    case "paragraph": {
      const xml = `<w:p>${paragraphProperties(b)}${runs(b.runs, links, notes)}</w:p>`;
      return b.indexLine ? indexField(xml, b.indexLine) : xml;
    }
    case "bullet":
    case "ordered":
      if (numbering)
        return `<w:p>${paragraphProperties(formatOnly(b), { numbering: numbering.properties(b) })}${runs(b.runs, links, notes)}</w:p>`;
      // Each level (v4 §2.3) indents one more step of 360 twips, as Word's lists.
      return `<w:p><w:pPr><w:ind w:left="${567 + 360 * b.level}" w:hanging="283"/></w:pPr>${run({ text: `${b.marker} `, bold: false, italic: false, superscript: false, subscript: false })}${runs(b.runs, links, notes)}</w:p>`;
    case "quote":
      if (notes.styled)
        return `<w:p>${paragraphProperties(formatOnly(b), { style: "Quote" })}${runs(b.runs, links, notes)}</w:p>`;
      return `<w:p><w:pPr><w:ind w:left="709" w:right="709"/></w:pPr>${runs(b.runs, links, notes)}</w:p>`;
    case "music":
      return (
        `<w:p><w:pPr><w:pStyle w:val="Caption"/><w:keepNext/></w:pPr>${run({ text: b.label, bold: false, italic: false, superscript: false, subscript: false })}</w:p>` +
        codeLines(b.lines, notes.styled, textParts)
      );
    case "code":
      return (
        codeLines(b.lines, notes.styled, undefined, b.highlighted) +
        (b.seq
          ? `<w:p><w:pPr><w:pStyle w:val="Caption"/></w:pPr>${numberedText(b.caption, b.seq, b.anchor)}</w:p>`
          : plain(b.caption, "Caption"))
      );
    case "box":
      return (
        `<w:p><w:pPr><w:pBdr><w:top w:val="single" w:sz="4" w:space="4" w:color="808080"/></w:pBdr></w:pPr>${b.seq ? numberedText(b.label, b.seq, b.anchor, true) : namedText(b.label, b.anchor)}</w:p>` +
        b.paragraphs
          .map(
            (p, i) => `<w:p>${paragraphProperties(b.layouts?.[i])}${runs(p, links, notes)}</w:p>`,
          )
          .join("")
      );
    case "formula": {
      const omml = equation(b.tex, notes);
      const label = (text: string) =>
        run({ text, bold: false, italic: false, superscript: false, subscript: false });
      const number = b.seq
        ? bookmark(b.anchor, label("(") + seqField(b.seq) + label(")"))
        : label(`(${b.number})`);
      if (omml === null)
        return b.seq
          ? `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${label(`${b.tex}\t`)}${number}</w:p>`
          : plain(`${b.tex}\t(${b.number})`, undefined, "center");
      // The equation stands on the centre tab, its number on the right one, as in Word.
      const tabs = `<w:tabs><w:tab w:val="center" w:pos="${Math.floor(width / 2)}"/><w:tab w:val="right" w:pos="${width}"/></w:tabs>`;
      const tab = "<w:r><w:tab/></w:r>";
      return `<w:p><w:pPr>${tabs}</w:pPr>${tab}${omml}${tab}${number}</w:p>`;
    }
    case "horizontalRule":
      return `<w:p><w:pPr><w:pStyle w:val="${RULE_STYLE}"/></w:pPr></w:p>`;
    case "pageBreak":
      return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    case "table":
    case "image":
    case "imageGroup":
      // Written by renderDocx, which knows the text width and the attachments.
      return "";
  }
}

/** The assignment supplies the title on the live route. Preserve the editor's
 * reading order and omit missing fields instead of inserting blank paragraphs.
 * The gaps shrink as lines wrap. Word can still reflow every field freely. */
function studentCoverXml(cover: ExportCover, page: PageSetup): string {
  const { top, bottom, left, right } = sidesOf(page);
  const width = page.widthTwips - left - right;
  const height = page.heightTwips - top - bottom;
  const school = [cover.institution, cover.unit, cover.study].filter(Boolean).join("\n");
  const date = [cover.place, cover.date].filter(Boolean).join(", ");
  const rows = [
    { text: school, weight: 0, title: false },
    { text: cover.student, weight: 6, title: false },
    { text: cover.workType, weight: cover.student ? 1 : 6, title: true },
    { text: cover.mentor, weight: 1, title: false },
    { text: date, weight: 6, title: false },
  ].filter((row) => row.text.trim());
  if (!rows.length) return "<w:p></w:p>";
  // Reserve two spare lines and estimate wrapping at a little over half an em.
  let room = height - 1080;
  let weights = 0;
  for (const [i, row] of rows.entries()) {
    const columns = Math.max(1, Math.floor(width / (row.title ? 240 : 165)));
    for (const line of row.text.split("\n")) {
      room -= Math.max(1, Math.ceil(line.length / columns)) * (row.title ? 660 : 470);
    }
    if (i > 0) weights += row.weight;
  }
  const gap = Math.max(0, Math.floor(room / Math.max(1, weights)));
  return rows
    .map(({ text, weight, title }, i) => {
      const before = i === 0 ? 0 : weight * gap;
      const spacing =
        '<w:spacing w:before="' + before + '" w:after="0" w:line="300" w:lineRule="auto"/>';
      return plain(text, title ? "Title" : undefined, "center").replace("<w:jc", spacing + "<w:jc");
    })
    .join("");
}

function coverXml(cover: ExportCover, title: string, endsWithSection: boolean): string {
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
  return (
    lines.map((l, i) => plain(l, i === 4 ? "Title" : undefined, "center")).join("") +
    // A landscape first block starts with a section break, which already starts a page.
    (endsWithSection ? "" : '<w:p><w:r><w:br w:type="page"/></w:r></w:p>')
  );
}

/** The margin of each side: the faculty's, or marginTwips on all four. */
export function sidesOf(page: PageSetup): {
  top: number;
  right: number;
  bottom: number;
  left: number;
} {
  const m = page.marginTwips;
  return page.margins ?? { top: m, right: m, bottom: m, left: m };
}

/** The text width between the side margins; a landscape page turns its margins with it. */
export function textWidthOf(page: PageSetup, landscape: boolean): number {
  const s = sidesOf(page);
  return landscape ? page.heightTwips - s.top - s.bottom : page.widthTwips - s.left - s.right;
}

const sectionOf = (page: PageSetup, landscape: boolean): string => {
  const [w, h] = landscape
    ? [page.heightTwips, page.widthTwips]
    : [page.widthTwips, page.heightTwips];
  const s = sidesOf(page);
  // A landscape page is the portrait page turned: its top is the portrait left, and so on.
  const [top, right, bottom, left] = landscape
    ? [s.left, s.top, s.right, s.bottom]
    : [s.top, s.right, s.bottom, s.left];
  return `<w:sectPr><w:pgSz w:w="${w}" w:h="${h}"${landscape ? ' w:orient="landscape"' : ""}/><w:pgMar w:top="${top}" w:right="${right}" w:bottom="${bottom}" w:left="${left}" w:header="709" w:footer="709" w:gutter="0"/></w:sectPr>`;
};

/** w:docDefaults of the faculty's body text; nothing without it, so the file stays byte-equal. */
function docDefaults(page: PageSetup): string {
  const t = page.text;
  if (t === undefined) return "";
  const font = `<w:rFonts w:ascii="${xmlEscape(t.font)}" w:hAnsi="${xmlEscape(t.font)}" w:cs="${xmlEscape(t.font)}" w:eastAsia="${xmlEscape(t.font)}"/>`;
  return `<w:docDefaults><w:rPrDefault><w:rPr>${font}<w:sz w:val="${t.halfPoints}"/><w:szCs w:val="${t.halfPoints}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="${t.line}" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`;
}

const PAGE_END = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const isLandscape = (b: ExportBlock): boolean =>
  (b.kind === "table" || b.kind === "image" || b.kind === "imageGroup") && b.landscape;

/** For a scope without a level-1 heading, the name of the chapter it stands in, or "". */
function parentChapter(
  blocks: readonly ExportBlock[],
  only: ReadonlySet<ExportBlock>,
): string | undefined {
  const isChapter = (b: ExportBlock) => b.kind === "heading" && b.level === 1;
  if ([...only].some(isChapter)) return undefined;
  const first = blocks.findIndex((b) => only.has(b));
  const chapter = blocks.slice(0, first).findLast(isChapter);
  return chapter?.kind === "heading" ? lineOf(chapter.runs).trim() : "";
}

/** The body of a page without the faculty's layout, split where the student opens a section. */
function sectionedBody(
  page: PageSetup,
  blocks: readonly ExportBlock[],
  plan: SectionPlan,
  parts: ReturnType<typeof sectionParts>,
  render: (b: ExportBlock, width: number, sheet: Sheet) => string,
  front: string,
  only?: ReadonlySet<ExportBlock>,
): string {
  const margins = sidesOf(page);
  const body = [front];
  const close = (section: Parameters<typeof sectionXml>[2]) =>
    sectionXml(page, { margins }, section, parts, null);
  let section: Parameters<typeof sectionXml>[2] = { landscape: false, counter: null };
  for (const b of blocks) {
    const opened = plan.opened.get(b);
    if (only && !only.has(b)) {
      // A section the student opened before the chapter still holds in it.
      if (opened)
        section = { ...section, state: opened, counter: opened.pageNumbering?.format ?? null };
      continue;
    }
    const state = opened ?? section.state ?? {};
    const landscape = isLandscape(b) || state.orientation === "landscape";
    if (opened || landscape !== section.landscape) {
      // A chapter alone starts the file: there is no section before it to close.
      if (!only || body.length > 1 || body[0] !== "")
        body.push(closeSection(body.pop()!, close(section)));
      const counter = state.pageNumbering?.format ?? null;
      const start = b.kind === "heading" ? b.section?.pageNumbering?.start : undefined;
      section = { landscape, counter, start, state, opens: opened !== undefined };
    }
    const sheet = sectionSheet(page, margins, landscape, state, plan.longestChapter);
    body.push(render(b, sheet.width, sheet));
  }
  return body.join("") + close(section);
}

/**
 * `images` holds the stored bytes of the attachments of this work. An image is printed only
 * when its bytes match the hash in the document; otherwise its place says it is unavailable.
 */
export function renderDocx(
  model: ExportModel,
  cover: ExportCover,
  page: PageSetup = A4_PAGE,
  images?: ExportImages,
  formulas: WorkBudget = workBudget(),
  lists: readonly CaptionList[] = [],
  aligns?: "matrix",
  abbreviations?: AbbreviationList,
): Uint8Array {
  const blocks = justifiedBlocks(model.blocks, page.justified);
  // ED-POB-53-SRV: one chapter has no cover, and prints only its own blocks and their notes.
  const only = model.scope && new Set(blocks.filter((_, i) => model.scope!.has(model.blocks[i]!)));
  const shown = only ? blocks.filter((b) => only.has(b)) : blocks;
  const links: Links = [];
  const styled = model.nativeLists === true;
  // Only a v5 work (native lists) marks its heading numbers: older exports keep their bytes.
  const notes: Notes = {
    xml: [],
    links: [],
    styled,
    formulas,
    ...(aligns && { aligns }),
    macros: model.macros,
    ...(model.nativeLists ? { headingNumbers: 0 } : {}),
    appendixMarks: new Map(
      lists
        .filter((list) => list.kind === "appendices")
        .flatMap((list) => list.entries.map(({ anchor, text }) => [anchor, text] as const)),
    ),
    ...(model.index ? { index: model.index } : {}),
    ...(only && { pageFallbacks: [] }),
  };
  const parts: ImagePart[] = [];
  const cache: ImageCache = new Map();
  let drawing = 0;
  const numbering = model.nativeLists ? createNumbering() : undefined;
  const captionAbove = page.captions?.figure === "above";
  const picture = (b: ExportImageBlock, width: number, above: boolean) =>
    imageXml(b, images, width, parts, cache, ++drawing, above);
  const plain = (b: ExportBlock, width: number, sheet?: Sheet): string =>
    b.kind === "imageGroup"
      ? imageGroupXml(
          b,
          width,
          (item, cell) => commentedBlock(picture(item, cell, false), item.kind, item.comments),
          captionAbove,
        )
      : b.kind === "table"
        ? tableXml(b, width, page, sheet)
        : b.kind === "image"
          ? picture(b, width, captionAbove)
          : block(b, links, notes, width, numbering);
  const render = (b: ExportBlock, width: number, sheet?: Sheet): string =>
    commentedBlock(plain(b, width, sheet), b.kind, b.comments);
  const plan = sectionPlan(blocks);
  // A subchapter alone has no level-1 heading for a header to point at, so it prints its name.
  const parent = only && parentChapter(blocks, only);
  const sections = plan
    ? { plan, parts: sectionParts({ ...plan, ...(parent !== undefined && { parent }) }) }
    : undefined;
  const under = new Map<ExportBlock, string>();
  let together = "";
  for (const list of lists) {
    const own = ownHeading(model.blocks, list);
    const state = own ? plan?.at(own) : undefined;
    const width = textWidth(page, sidesOf(page), state?.orientation === "landscape", state);
    const xml = wordList(list, width, own === null);
    if (own) under.set(own, xml);
    else together += xml;
  }
  // ED-POB-51-SRV: under the student's own heading, otherwise on a page of its own.
  let ownPage = "";
  if (abbreviations) {
    const width = textWidthOf(page, false);
    const own = ownHeading(model.blocks, abbreviations);
    if (own) under.set(own, abbreviationTable(abbreviations, width));
    else ownPage = abbreviationPage(abbreviations, width);
  }
  let mainBody: string;
  let hasFooter = false;
  if (page.layout) {
    const cover0 = only
      ? ""
      : studentCoverXml({ ...cover, workType: cover.workType || model.title }, page);
    const result = pagedBody(
      page,
      { ...page.layout, margins: sidesOf(page) },
      cover0,
      blocks,
      render,
      { together, under, page: ownPage },
      sections,
      only,
    );
    mainBody = result.xml;
    hasFooter = result.hasFooter;
  } else if (sections) {
    const [first] = shown;
    const opens = !!first && (isLandscape(first) || sections.plan.opened.has(first));
    // The break of the section takes the place of the page break before the first block.
    const cover0 = only ? "" : coverXml(cover, model.title, opens && !together);
    const pageEnd = opens ? "" : PAGE_END;
    mainBody = sectionedBody(
      page,
      blocks,
      sections.plan,
      sections.parts,
      (b, width, sheet) => render(b, width, sheet) + (under.get(b) ?? ""),
      cover0 + (together && together + pageEnd),
      only,
    );
  } else {
    // The historical version endpoint keeps its page flow: no counters and no print sections.
    let landscape = false;
    const body: string[] = [];
    for (const b of shown) {
      if (isLandscape(b) !== landscape) {
        // A chapter alone has no page before it to close.
        if (body.length > 0 || !only)
          body.push(`<w:p><w:pPr>${sectionOf(page, landscape)}</w:pPr></w:p>`);
        landscape = !landscape;
      }
      body.push(render(b, textWidthOf(page, landscape)) + (under.get(b) ?? ""));
    }
    const first = blocks[0];
    const cover0 = only
      ? ""
      : coverXml(cover, model.title, first !== undefined && isLandscape(first));
    const lead = together + ownPage;
    const front = lead && lead + PAGE_END;
    mainBody = cover0 + front + body.join("") + sectionOf(page, landscape);
  }
  if (styled) {
    const resolve = withoutDanglingRefs([mainBody, ...notes.xml]);
    mainBody = resolve(mainBody);
    notes.xml = notes.xml.map(resolve);
  }
  if (only) {
    const resolve = outsideChapter([mainBody, ...notes.xml], notes.pageFallbacks!);
    mainBody = continuedSequences(resolve(mainBody));
    notes.xml = notes.xml.map(resolve);
  }
  if (model.comments) mainBody = commentedWork(mainBody, model.comments.onWork);
  const mathNs = mainBody.includes("<m:oMath") ? ` xmlns:m="${MATH_NS}"` : "";
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  // Parts for footnotes only when the work has one, so a work without stays byte-equal.
  const comments = commentParts(head, model.comments);
  const nums = numbering?.xml();
  const numParts: [string, string][] = nums
    ? [["word/numbering.xml", `${head}<w:numbering ${NS}>${nums}</w:numbering>`]]
    : [];
  const running = sections?.parts.files() ?? [];
  const evens = sections?.parts.evens === true;
  const sectionRels =
    running
      .map(
        ({ id, kind, n }) =>
          `<Relationship Id="${id}" Type="${REL}/${kind}" Target="${kind}${n}.xml"/>`,
      )
      .join("") +
    (evens ? `<Relationship Id="rIdSet" Type="${REL}/settings" Target="settings.xml"/>` : "");
  const WORD_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml";
  const sectionTypes =
    running
      .map(
        ({ kind, n }) =>
          `<Override PartName="/word/${kind}${n}.xml" ContentType="${WORD_TYPE}.${kind}+xml"/>`,
      )
      .join("") +
    (evens
      ? `<Override PartName="/word/settings.xml" ContentType="${WORD_TYPE}.settings+xml"/>`
      : "");
  const hasNotes = notes.xml.length > 0;
  const separators =
    '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>';
  const noteParts: [string, string][] = hasNotes
    ? [
        [
          "word/footnotes.xml",
          `${head}<w:footnotes ${NS}>${separators}${notes.xml.join("")}</w:footnotes>`,
        ],
        [
          "word/_rels/footnotes.xml.rels",
          `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${notes.links.map((href, i) => `<Relationship Id="rIdF${i + 1}" Type="${REL}/hyperlink" Target="${xmlEscape(href)}" TargetMode="External"/>`).join("")}</Relationships>`,
        ],
      ]
    : [];
  const styles = (id: string, name: string, props: string) =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${styled ? '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' : ""}${props}</w:style>`;
  const stylesXml = `${head}<w:styles ${NS}>${docDefaults(page)}${styles("Title", "Title", '<w:rPr><w:b/><w:sz w:val="40"/></w:rPr>')}${[1, 2, 3].map((n) => styles(`Heading${n}`, `heading ${n}`, `<w:pPr><w:keepNext/>${styled ? `<w:outlineLvl w:val="${n - 1}"/>` : ""}</w:pPr><w:rPr><w:b/><w:sz w:val="${36 - n * 4}"/></w:rPr>`)).join("")}${styles("Caption", "caption", '<w:rPr><w:i/><w:sz w:val="20"/></w:rPr>')}${hasNotes ? styles("FootnoteText", "footnote text", '<w:rPr><w:sz w:val="20"/></w:rPr>') : ""}${styled ? v5Styles(hasNotes) + definitionStyles(mainBody) + ruleStyle(mainBody) + ownStyles(model.styles) : ""}</w:styles>`;
  const docRels = `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdS" Type="${REL}/styles" Target="styles.xml"/>${nums ? `<Relationship Id="rIdNum" Type="${REL}/numbering" Target="numbering.xml"/>` : ""}${hasFooter ? `<Relationship Id="rIdPage" Type="${REL}/footer" Target="footer1.xml"/>` : ""}${hasNotes ? `<Relationship Id="rIdN" Type="${REL}/footnotes" Target="footnotes.xml"/>` : ""}${comments.rels}${links.map((href, i) => `<Relationship Id="rIdL${i + 1}" Type="${REL}/hyperlink" Target="${xmlEscape(href)}" TargetMode="External"/>`).join("")}${parts.map((p, i) => `<Relationship Id="rIdI${i + 1}" Type="${REL}/image" Target="media/${p.name}"/>`).join("")}${sectionRels}</Relationships>`;
  const mediaTypes =
    (parts.some((p) => p.type === "png")
      ? '<Default Extension="png" ContentType="image/png"/>'
      : "") +
    (parts.some((p) => p.type === "jpeg")
      ? '<Default Extension="jpg" ContentType="image/jpeg"/>'
      : "");
  // ED-NOV-02: the title of the work in the properties of the file, as the ODT and the PDF state
  // it. Only a v5 work with a title has the part, so every other DOCX keeps its bytes.
  const named = styled && model.title.trim() !== "";
  // v5 §2.32: a date field reads when the file was created, and a field of the title or the
  // mentor reads a property of the file.
  const created =
    model.createdAt === undefined
      ? ""
      : new Date(model.createdAt).toISOString().replace(/\.\d{3}Z$/, "Z");
  const core = named || created !== "";
  const customParts: [string, string][] = model.properties
    ? [
        [
          "docProps/custom.xml",
          `${head}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">${model.properties
            .map(
              ([name, value], i) =>
                `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="${i + 2}" name="${xmlEscape(name)}"><vt:lpwstr>${xmlEscape(value)}</vt:lpwstr></property>`,
            )
            .join("")}</Properties>`,
        ],
      ]
    : [];
  const coreParts: [string, string][] = core
    ? [
        [
          "docProps/core.xml",
          `${head}<cp:coreProperties xmlns:cp="${PACKAGE}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"${created === "" ? "" : ' xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"'}>${named ? `<dc:title>${xmlEscape(model.title)}</dc:title>` : ""}${created === "" ? "" : `<dcterms:created xsi:type="dcterms:W3CDTF">${created}</dcterms:created>`}</cp:coreProperties>`,
        ],
      ]
    : [];
  const enc = new TextEncoder();
  return writeZip(
    [
      [
        "[Content_Types].xml",
        `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${mediaTypes}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>${nums ? '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' : ""}${hasFooter ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>' : ""}${hasNotes ? '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>' : ""}${core ? '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' : ""}${model.properties ? '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/>' : ""}${comments.types}${sectionTypes}</Types>`,
      ],
      [
        "_rels/.rels",
        `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/>${core ? `<Relationship Id="rId2" Type="${PACKAGE}/relationships/metadata/core-properties" Target="docProps/core.xml"/>` : ""}${model.properties ? `<Relationship Id="rId3" Type="${REL}/custom-properties" Target="docProps/custom.xml"/>` : ""}</Relationships>`,
      ],
      ["word/_rels/document.xml.rels", docRels],
      ["word/styles.xml", stylesXml],
      [
        "word/document.xml",
        `${head}<w:document ${NS}${mathNs}><w:body>${mainBody}</w:body></w:document>`,
      ],
      ...numParts,
      ...(hasFooter && page.layout
        ? [["word/footer1.xml", `${head}<w:ftr ${NS}>${footerXml(page.layout)}</w:ftr>`]]
        : []),
      ...running.map(({ kind, n, xml }) => {
        const tag = kind === "header" ? "hdr" : "ftr";
        return [`word/${kind}${n}.xml`, `${head}<w:${tag} ${NS}>${xml}</w:${tag}>`];
      }),
      ...(evens
        ? [["word/settings.xml", `${head}<w:settings ${NS}><w:evenAndOddHeaders/></w:settings>`]]
        : []),
      ...noteParts,
      ...coreParts,
      ...customParts,
      ...comments.parts,
    ]
      .map(([name, xml]): ZipEntry => ({ name: name!, data: enc.encode(xml) }))
      .concat(parts.map((p): ZipEntry => ({ name: `word/media/${p.name}`, data: p.bytes }))),
  );
}
