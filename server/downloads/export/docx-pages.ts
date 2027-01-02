import type { DocumentSection, PageSetup } from "../../domain/index.ts";
import { runningHeight, type SectionParts, type SectionPlan } from "./docx-sections.ts";
import { lineOf, type ExportBlock } from "./model.ts";
import type { Sheet } from "./table-fit.ts";
import { xmlEscape } from "./xml.ts";

type Layout = NonNullable<PageSetup["layout"]> & { margins: NonNullable<PageSetup["margins"]> };
type Counter = "decimal" | "lowerRoman" | "upperRoman" | null;
type Section = {
  landscape: boolean;
  counter: Counter;
  start?: number | undefined;
  /** What the sections of the student say here (§2.22), and whether one of them opens here. */
  state?: DocumentSection;
  opens?: boolean;
};
/** The sections of the student and the files of their headers and footers. */
export type StudentSections = { readonly plan: SectionPlan; readonly parts: SectionParts };

export function footerXml(layout: NonNullable<PageSetup["layout"]>): string {
  return `<w:p><w:pPr><w:spacing w:line="240" w:lineRule="auto"/><w:jc w:val="${layout.numberPosition}"/></w:pPr><w:fldSimple w:instr="PAGE"/></w:p>`;
}

/** A turned page is bound at its top, so the extra margin for binding stands there. */
const guttersOf = (landscape: boolean, state: DocumentSection | undefined) => {
  const gutter = state?.gutter ?? 0;
  return landscape ? { top: gutter, side: 0 } : { top: 0, side: gutter };
};

export function textWidth(
  page: PageSetup,
  m: Layout["margins"],
  landscape: boolean,
  state?: DocumentSection,
): number {
  return landscape
    ? page.heightTwips - m.top - m.bottom
    : page.widthTwips - m.left - m.right - guttersOf(false, state).side;
}

/** What the text has on a page of a section: a header or footer taller than its margin takes of it. */
export function sectionSheet(
  page: PageSetup,
  m: Layout["margins"],
  landscape: boolean,
  state: DocumentSection,
  longestChapter: string,
): Sheet {
  const width = textWidth(page, m, landscape, state);
  const [top, bottom] = landscape
    ? [m.left + guttersOf(true, state).top, m.right]
    : [m.top, m.bottom];
  const size = (page.text?.halfPoints ?? 24) * 10;
  const taken = (margin: number, running: DocumentSection["headers"]) =>
    Math.max(margin, edgeOf(margin) + runningHeight(running, width, size, longestChapter));
  return {
    width,
    height:
      (landscape ? page.widthTwips : page.heightTwips) -
      taken(top, state.headers) -
      taken(bottom, state.footers),
  };
}

/** The place of a header or footer, from the edge of the page. */
const edgeOf = (margin: number) => Math.min(709, Math.round(margin / 2));

export function sectionXml(
  page: PageSetup,
  { margins: m }: Pick<Layout, "margins">,
  { landscape, counter, start, state = {}, opens = false }: Section,
  parts?: SectionParts,
  /** The footer of the faculty's profile; null where the page has no profile. */
  profile: string | null = "rIdPage",
): string {
  const w = landscape ? page.heightTwips : page.widthTwips;
  const h = landscape ? page.widthTwips : page.heightTwips;
  const gutter = guttersOf(landscape, state);
  const [top, right, bottom, left] = landscape
    ? [m.left + gutter.top, m.top, m.right, m.bottom]
    : [m.top, m.right, m.bottom, m.left];
  const own = counter ? profile : null;
  const running = parts?.references(state, textWidth(page, m, landscape, state), opens, own) ?? {
    xml: own ? `<w:footerReference w:type="default" r:id="${own}"/>` : "",
    titlePage: "",
  };
  const number = counter
    ? `<w:pgNumType w:fmt="${counter}"${start ? ` w:start="${start}"` : ""}/>`
    : "";
  return `<w:sectPr>${running.xml}<w:pgSz w:w="${w}" w:h="${h}"${landscape ? ' w:orient="landscape"' : ""}/><w:pgMar w:top="${top}" w:right="${right}" w:bottom="${bottom}" w:left="${left}" w:header="${edgeOf(top)}" w:footer="${edgeOf(bottom)}" w:gutter="${gutter.side}"/>${number}${running.titlePage}</w:sectPr>`;
}

// Attach the boundary to the existing paragraph. A full preceding page must not
// acquire an extra blank paragraph (and therefore an extra printed page).
export function closeSection(xml: string, sect: string): string {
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
function printHeadings(
  blocks: readonly ExportBlock[],
  layout: Layout,
  page: PageSetup,
  sections?: SectionPlan,
) {
  const title = contentsTitle(blocks);
  const headings = new Map<ExportBlock, Heading>();
  const targets = new Map<ExportBlock, number>();
  const entries: string[] = [];
  const state = title ? sections?.at(title) : undefined;
  const width = textWidth(page, layout.margins, state?.orientation === "landscape", state);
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
  render: (block: ExportBlock, width: number, sheet?: Sheet) => string,
  /** ED-POB-129-SRV: the lists, each under its own heading of the student or together. */
  lists: ListsPlan = NO_LISTS,
  /** ED-POB-123-SRV: the sections of the student; without them the file is as before. */
  sections?: StudentSections,
  /** ED-POB-53-SRV: print only these; numbers and sections follow the whole work. */
  only?: ReadonlySet<ExportBlock>,
) {
  const plan = printHeadings(blocks, layout, page, sections?.plan);
  const body = [cover];
  let section: Section = { landscape: false, counter: null };
  let state: DocumentSection = {};
  let beforeIntro = layout.numberStart === "intro";
  let hasFooter = false;
  let first = true;
  let breaks = 0;
  /** What follows the page of a list starts a new one. */
  let afterPage = false;
  for (const b of blocks) {
    if (b.kind === "pageBreak") {
      if (!only || only.has(b)) breaks++;
      continue;
    }
    if (afterPage) {
      breaks = Math.max(breaks, 1);
      afterPage = false;
    }
    const intro =
      beforeIntro && b.kind === "heading" && b.level <= 2 && isIntroduction(lineOf(b.runs));
    if (intro) beforeIntro = false;
    const opened = sections?.plan.opened.get(b);
    state = opened ?? state;
    if (only && !only.has(b)) continue;
    const landscape =
      state.orientation === "landscape" ||
      ((b.kind === "table" || b.kind === "image" || b.kind === "imageGroup") && b.landscape);
    // Numbers the student has set hold from there on, also over the change at the introduction.
    const set = state.pageNumbering;
    const counter =
      set?.format ?? (beforeIntro ? (layout.romanFront ? "upperRoman" : null) : "decimal");
    if (first || intro || opened || landscape !== section.landscape) {
      // A chapter alone starts the file: there is no cover to close.
      if (!only || !first) {
        body[body.length - 1] = closeSection(
          body[body.length - 1]!,
          sectionXml(page, layout, section, sections?.parts),
        );
      }
      section = { landscape, counter, state, opens: opened !== undefined };
      // The cover is the first page of the count, where the file has one.
      if (first || (intro && !set)) section.start = layout.numberStart === "all" && !only ? 2 : 1;
      if (b.kind === "heading") section.start = b.section?.pageNumbering?.start ?? section.start;
      if (counter && !state.footers) hasFooter = true;
      if (breaks > 0) breaks--;
    }
    const width = textWidth(page, layout.margins, landscape, state);
    const sheet =
      sections &&
      sectionSheet(page, layout.margins, landscape, state, sections.plan.longestChapter);
    let xml = render(plan.headings.get(b) ?? b, width, sheet);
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
  return { xml: body.join("") + sectionXml(page, layout, section, sections?.parts), hasFooter };
}
