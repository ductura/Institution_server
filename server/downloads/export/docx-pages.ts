import type { PageSetup } from "../../domain/index.ts";
import type { ExportBlock } from "./model.ts";
import { xmlEscape } from "./xml.ts";

type Layout = NonNullable<PageSetup["layout"]>;
type Counter = "decimal" | "upperRoman" | null;
type Section = { landscape: boolean; counter: Counter; start?: number };

export function defaults(layout: Layout): string {
  const font = xmlEscape(layout.font);
  const size = Math.round(layout.size * 2);
  const line = Math.round(layout.spacing * 240);
  return `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:widowControl/><w:spacing w:after="0" w:line="${line}" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>`;
}

export function footerXml(layout: Layout): string {
  return `<w:p><w:pPr><w:spacing w:line="240" w:lineRule="auto"/><w:jc w:val="${layout.numberPosition}"/></w:pPr><w:fldSimple w:instr="PAGE"/></w:p>`;
}

function sectionXml(
  page: PageSetup,
  layout: Layout,
  { landscape, counter, start }: Section,
): string {
  const w = landscape ? page.heightTwips : page.widthTwips;
  const h = landscape ? page.widthTwips : page.heightTwips;
  const { top, right, bottom, left } = layout.margins;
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
  if (xml.startsWith("<w:p><w:pPr>")) {
    return xml.replace(/^(<w:p><w:pPr>(?:<w:pStyle [^>]+\/>)?)/u, "$1<w:pageBreakBefore/>");
  }
  return xml.replace("<w:p>", "<w:p><w:pPr><w:pageBreakBefore/></w:pPr>");
}

export function isIntroduction(text: string): boolean {
  return /^(?:(?:\d+(?:\.\d+)*|[ivxlcdm]+)[.)]?\s+)?(?:uvod(?: i svrha rada)?|introduction)\s*[:.]?$/iu.test(
    text.trim(),
  );
}

/** Section properties describe the preceding content. Switch counters only
 * once at the first qualifying heading, and continue across landscape inserts. */
export function pagedBody(
  page: PageSetup,
  layout: Layout,
  cover: string,
  blocks: readonly ExportBlock[],
  render: (block: ExportBlock, width: number) => string,
) {
  const body = [cover];
  let section: Section = { landscape: false, counter: null };
  let beforeIntro = layout.numberStart === "intro";
  let hasFooter = false;
  let first = true;
  let breaks = 0;
  for (const b of blocks) {
    if (b.kind === "pageBreak") {
      breaks++;
      continue;
    }
    const intro =
      beforeIntro &&
      b.kind === "heading" &&
      b.level <= 2 &&
      isIntroduction(b.runs.map((r) => r.text).join(""));
    if (intro) beforeIntro = false;
    const landscape = (b.kind === "table" || b.kind === "image") && b.landscape;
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
    const width =
      (landscape ? page.heightTwips : page.widthTwips) - layout.margins.left - layout.margins.right;
    const xml = render(b, width);
    if (breaks > 1) body.push("<w:p><w:pPr><w:pageBreakBefore/></w:pPr></w:p>".repeat(breaks - 1));
    body.push(breaks ? breakBefore(xml) : xml);
    breaks = 0;
    first = false;
  }
  if (breaks) body.push("<w:p><w:pPr><w:pageBreakBefore/></w:pPr></w:p>".repeat(breaks));
  return { xml: body.join("") + sectionXml(page, layout, section), hasFooter };
}
