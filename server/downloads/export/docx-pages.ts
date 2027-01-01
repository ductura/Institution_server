import type { PageSetup } from "../../domain/index.ts";
import { lineOf, type ExportBlock } from "./model.ts";
import { xmlEscape } from "./xml.ts";

type Layout = NonNullable<PageSetup["layout"]> & { margins: NonNullable<PageSetup["margins"]> };
type Counter = "decimal" | "upperRoman" | null;
type Section = { landscape: boolean; counter: Counter; start?: number };

export function footerXml(layout: NonNullable<PageSetup["layout"]>): string {
  return `<w:p><w:pPr><w:spacing w:line="240" w:lineRule="auto"/><w:jc w:val="${layout.numberPosition}"/></w:pPr><w:fldSimple w:instr="PAGE"/></w:p>`;
}

function sectionXml(
  page: PageSetup,
  layout: Layout,
  { landscape, counter, start }: Section,
): string {
  const w = landscape ? page.heightTwips : page.widthTwips;
  const h = landscape ? page.widthTwips : page.heightTwips;
  const m = layout.margins;
  const [top, right, bottom, left] = landscape
    ? [m.left, m.top, m.right, m.bottom]
    : [m.top, m.right, m.bottom, m.left];
  const footer = counter ? '<w:footerReference w:type="default" r:id="rIdPage"/>' : "";
  const number = counter
    ? `<w:pgNumType w:fmt="${counter}"${start ? ` w:start="${start}"` : ""}/>`
    : "";
  return `<w:sectPr>${footer}<w:pgSz w:w="${w}" w:h="${h}"${landscape ? ' w:orient="landscape"' : ""}/><w:pgMar w:top="${top}" w:right="${right}" w:bottom="${bottom}" w:left="${left}" w:header="${Math.min(709, Math.round(top / 2))}" w:footer="${Math.min(709, Math.round(bottom / 2))}" w:gutter="0"/>${number}</w:sectPr>`;
}

// Attach the boundary to the existing paragraph. A full preceding page must not
// acquire an extra blank paragraph (and therefore an extra printed page).
function closeSection(xml: string, sect: string): string {
  const at = xml.lastIndexOf("<w:p>");
  if (at < 0 || !xml.endsWith("</w:p>")) {
    return xml + `<w:p><w:pPr><w:spacing w:line="1" w:lineRule="exact"/>${sect}</w:pPr></w:p>`;
  }
  const last = xml.slice(at);
  return (
    xml.slice(0, at) +
    (last.startsWith("<w:p><w:pPr>")
      ? last.replace("</w:pPr>", sect + "</w:pPr>")
      : last.replace("<w:p>", `<w:p><w:pPr>${sect}</w:pPr>`))
  );
}

function breakBefore(xml: string): string {
  // The first paragraph, also when it is a cell of a table whose caption is below. The order in
  // w:pPr is fixed: style, keepNext, keepLines, pageBreakBefore. The break of the document takes the
  // place of what the paragraph says about its own.
  return xml.replace(
    /<w:p>(?:<w:pPr>((?:<w:pStyle [^>]+\/>)?(?:<w:keepNext[^>]*\/>)?(?:<w:keepLines[^>]*\/>)?)(?:<w:pageBreakBefore[^>]*\/>)?|)/u,
    (_all, before?: string) =>
      before === undefined
        ? "<w:p><w:pPr><w:pageBreakBefore/></w:pPr>"
        : `<w:p><w:pPr>${before}<w:pageBreakBefore/>`,
  );
}

export function isIntroduction(text: string): boolean {
  return /^(?:(?:\d+(?:\.\d+)*|[ivxlcdm]+)[.)]?\s+)?(?:uvod(?: i svrha rada)?|introduction)\s*[:.]?$/iu.test(
    text.trim(),
  );
}

type Heading = Extract<ExportBlock, { kind: "heading" }>;
const headingText = (b: Heading) => lineOf(b.runs).trim();
/** Longer than any contents heading, accents typed apart included. */
const LONGEST_CONTENTS_HEADING = 1000;
const isContents = (text: string) =>
  text.length <= LONGEST_CONTENTS_HEADING &&
  /^(?:sadrzaj|table of contents|contents)\s*[:.]?$/iu.test(
    text.normalize("NFD").replace(/\p{M}/gu, ""),
  );

/** One sequence for the printed headings, the contents and inline references. */
export function printHeadingNumberer(numberStart: Layout["numberStart"]) {
  const counters: number[] = [];
  let beforeIntro = numberStart === "intro";
  return (level: Heading["level"], text: string, unnumbered = false) => {
    if (level <= 2 && isIntroduction(text)) beforeIntro = false;
    const listed = !beforeIntro && !isContents(text) && !!text;
    if (!listed || unnumbered) return { listed, number: "", reference: text || "[?]" };
    counters.length = level;
    counters[level - 1] = (counters[level - 1] ?? 0) + 1;
    const prefix = /^(\d+(?:\.\d+)*|[ivxlcdm]+)([.)])?\s+/iu.exec(text);
    const explicit = prefix?.[1];
    const number = explicit ? "" : counters.filter(Boolean).join(".");
    // A bare Roman letter can be part of the title ("I što dalje", "C programski jezik").
    // Keep the heading layout as before, but do not abbreviate its reference to that letter.
    const ambiguous =
      explicit !== undefined && prefix?.[2] === undefined && /^[ivxlcdm]$/iu.test(explicit);
    return { listed, number, reference: ambiguous ? text : (explicit ?? number) };
  };
}

/** Only an empty contents heading requests generated entries. Never supplement a manual list,
 * even one on a separate page. */
function contentsTitle(blocks: readonly ExportBlock[]) {
  const index = blocks.findIndex(
    (b) => b.kind === "heading" && b.level <= 2 && isContents(headingText(b)),
  );
  if (index < 0) return null;
  for (let i = index + 1; i < blocks.length; i++) {
    const b = blocks[i]!;
    if (b.kind === "heading") break;
    if (b.kind === "pageBreak" || (b.kind === "paragraph" && b.runs.length === 0)) continue;
    return null;
  }
  return blocks[index]!;
}

// LibreOffice drops the page numbers of PAGEREF fields nested in a TOC when
// converting to PDF. Expose the TOC and its outline levels to Word 2013+. Both
// projections share the same linked paragraphs, tabs and section boundaries.
function wordContents(markup: string) {
  return `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"><mc:Choice Requires="w15">${markup}</mc:Choice><mc:Fallback/></mc:AlternateContent>`;
}

const tocStart = wordContents(
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    '<w:r><w:instrText xml:space="preserve"> TOC \\u \\h </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>',
);
const tocEnd = wordContents('<w:r><w:fldChar w:fldCharType="end"/></w:r>');

/** The contents and the body must use exactly the same chapter labels. Page references
 * resolve at layout time, after text has wrapped and section numbering has restarted.
 * Where numbering starts at the introduction, list the main chapters only. */
function printHeadings(blocks: readonly ExportBlock[], layout: Layout, page: PageSetup) {
  const title = contentsTitle(blocks);
  const headings = new Map<ExportBlock, Heading>();
  const targets = new Map<ExportBlock, number>();
  const entries: string[] = [];
  const width = page.widthTwips - layout.margins.left - layout.margins.right;
  const numberOf = printHeadingNumberer(layout.numberStart);
  for (const b of blocks) {
    if (b.kind !== "heading") continue;
    const text = headingText(b);
    // An appendix keeps its letter and does not count among the chapters.
    const counted = numberOf(b.level, text, b.unnumbered || b.appendix);
    const number = b.appendix ? b.number : counted.number;
    const { listed } = counted;
    headings.set(b, { ...b, number });
    if (!title || !listed) continue;
    const id = targets.size + 1;
    targets.set(b, id);
    const label = number ? `${number} ${text}` : text;
    const ref = `<w:r><w:tab/></w:r><w:fldSimple w:instr="PAGEREF Ductura${id} \\h" w:dirty="true"/>`;
    entries.push(
      `<w:p><w:pPr><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${width}"/></w:tabs><w:ind w:left="${(b.level - 1) * 360}"/></w:pPr>${id === 1 ? tocStart : ""}<w:hyperlink w:anchor="Ductura${id}"><w:r><w:t>${xmlEscape(label)}</w:t></w:r></w:hyperlink>${ref}</w:p>`,
    );
  }
  const last = entries.length - 1;
  if (last >= 0) entries[last] = entries[last]!.replace(/<\/w:p>$/u, tocEnd + "</w:p>");
  return { title, xml: entries.join(""), targets, headings };
}

export type ListsPlan = {
  readonly together: string;
  readonly under: ReadonlyMap<ExportBlock, string>;
  /** ED-POB-51-SRV: a list with pages of its own, after the others. */
  readonly page?: string;
};
export const NO_LISTS: ListsPlan = { together: "", under: new Map() };

/** Section properties describe the preceding content. Switch counters only
 * once at the first qualifying heading, and continue across landscape inserts. */
export function pagedBody(
  page: PageSetup,
  layout: Layout,
  cover: string,
  blocks: readonly ExportBlock[],
  render: (block: ExportBlock, width: number) => string,
  /** ED-POB-129-SRV: the lists, each under its own heading of the student or together. */
  lists: ListsPlan = NO_LISTS,
) {
  const plan = printHeadings(blocks, layout, page);
  const body = [cover];
  let section: Section = { landscape: false, counter: null };
  let beforeIntro = layout.numberStart === "intro";
  let hasFooter = false;
  let first = true;
  let breaks = 0;
  /** What follows the page of a list starts a new one. */
  let afterPage = false;
  for (const b of blocks) {
    if (b.kind === "pageBreak") {
      breaks++;
      continue;
    }
    if (afterPage) {
      breaks = Math.max(breaks, 1);
      afterPage = false;
    }
    const intro =
      beforeIntro && b.kind === "heading" && b.level <= 2 && isIntroduction(lineOf(b.runs));
    if (intro) beforeIntro = false;
    const landscape =
      (b.kind === "table" || b.kind === "image" || b.kind === "imageGroup") && b.landscape;
    const counter = beforeIntro ? (layout.romanFront ? "upperRoman" : null) : "decimal";
    if (first || intro || landscape !== section.landscape) {
      body[body.length - 1] = closeSection(
        body[body.length - 1]!,
        sectionXml(page, layout, section),
      );
      section = { landscape, counter };
      if (first || intro) section.start = layout.numberStart === "all" ? 2 : 1;
      if (counter) hasFooter = true;
      if (breaks > 0) breaks--;
    }
    const width = landscape
      ? page.heightTwips - layout.margins.top - layout.margins.bottom
      : page.widthTwips - layout.margins.left - layout.margins.right;
    let xml = render(plan.headings.get(b) ?? b, width);
    const target = plan.targets.get(b);
    // TOC \u reads outline levels. Keep the contents title and any excluded
    // front matter out of the result when the reader refreshes it in Word.
    if (plan.targets.size > 0 && b.kind === "heading") {
      const level = target === undefined ? 9 : b.level - 1;
      const outline = wordContents(`<w:outlineLvl w:val="${level}"/>`);
      xml = xml.replace("</w:pPr>", outline + "</w:pPr>");
    }
    if (b === plan.title) {
      xml += plan.xml + lists.together + (lists.page ?? "");
      afterPage = Boolean(lists.page);
    }
    xml += lists.under.get(b) ?? "";
    if (target !== undefined) {
      xml = xml
        .replace(
          "</w:pPr>",
          `</w:pPr><w:bookmarkStart w:id="${target}" w:name="Ductura${target}"/>`,
        )
        .replace("</w:p>", `<w:bookmarkEnd w:id="${target}"/></w:p>`);
    }
    if (breaks > 1) body.push("<w:p><w:pPr><w:pageBreakBefore/></w:pPr></w:p>".repeat(breaks - 1));
    // Without a contents heading the lists open the work, on pages of their own.
    const front = lists.together + (lists.page ?? "");
    if (first && !plan.title && front) body.push(front + breakBefore(xml));
    else body.push(breaks ? breakBefore(xml) : xml);
    breaks = 0;
    first = false;
  }
  // A separator without following content must not create a blank final sheet.
  return { xml: body.join("") + sectionXml(page, layout, section), hasFooter };
}
