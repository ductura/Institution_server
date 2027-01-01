// The formatting of document v5 (docs/contracts/document-schema-v5.md §2.18, §2.21 and §3) as
// Word properties. What the document leaves out is not written, so the faculty's defaults hold
// and a work without these fields keeps its bytes.
import { DOCUMENT_COLOR_HEX, type BlockLayout, type DocumentColor } from "../../domain/index.ts";
import type { ExportRun, ExportStyle, Layout } from "./model.ts";
import { xmlEscape } from "./xml.ts";

/** One step of `indent`, as the levels of a list. */
const INDENT_STEP = 360;
/** The paragraph styles of a list of definitions; a description stands two steps in. */
const DEFINITION_STYLES = { term: "DefinitionTerm", description: "DefinitionDescription" } as const;
export const DESCRIPTION_LEFT = 2 * INDENT_STEP;

const WORD_LEADERS = { dots: "dot", dashes: "hyphen", line: "underscore" } as const;

const WORD_LINES = {
  single: "single",
  double: "double",
  dotted: "dotted",
  dashed: "dash",
  wavy: "wave",
} as const;

const hex = (color: DocumentColor, shade: "text" | "fill"): string =>
  DOCUMENT_COLOR_HEX[color][shade].slice(1);

export function runFormat(r: ExportRun): string {
  return (
    (r.smallCaps ? "<w:smallCaps/>" : "") +
    (r.color ? `<w:color w:val="${hex(r.color, "text")}"/>` : "") +
    (r.letterSpacing === undefined ? "" : `<w:spacing w:val="${r.letterSpacing}"/>`)
  );
}

export function underlineOf(r: ExportRun): string {
  const own = r.underlineStyle;
  if (own) {
    const color = own.color ? ` w:color="${hex(own.color, "text")}"` : "";
    return `<w:u w:val="${WORD_LINES[own.style]}"${color}/>`;
  }
  return r.underline || r.href !== undefined ? '<w:u w:val="single"/>' : "";
}

/** Word's on/off property: `false` is written too, since it turns off what a style turns on. */
const flag = (name: string, value: boolean | undefined): string =>
  value === undefined ? "" : `<w:${name}${value ? "" : ' w:val="0"'}/>`;

const attribute = (name: string, value: number | undefined): string =>
  value === undefined ? "" : ` w:${name}="${value}"`;

const element = (name: string, attributes: string): string =>
  attributes === "" ? "" : `<w:${name}${attributes}/>`;

/** `under` is the border of the paragraph's style: Word joins the two side by side, the document does not. */
function borders(border: BlockLayout["border"], under: BlockLayout["border"]): string {
  if (border === undefined) return "";
  const color = border.color ? hex(border.color, "text") : "auto";
  // The order inside w:pBdr is fixed, and it is not that of the document.
  const sides = (["top", "left", "bottom", "right"] as const)
    .filter((side) => border.sides.includes(side) || under?.sides.includes(side))
    .map((side) =>
      border.sides.includes(side)
        ? `<w:${side} w:val="${border.style}" w:sz="${border.width}" w:space="4" w:color="${color}"/>`
        : `<w:${side} w:val="nil"/>`,
    );
  return `<w:pBdr>${sides.join("")}</w:pBdr>`;
}

/**
 * The tab stops (v5 §2.18) in the order of their positions. Word adds them to those of the style
 * `under`; the document puts them in their place, so a stop only the style has is cleared.
 */
function tabs(own: BlockLayout["tabStops"], under: BlockLayout["tabStops"]): string {
  if (own === undefined) return "";
  const stops = [
    ...own.map(({ align, leader, position }) => ({
      position,
      look: `w:val="${align}"${leader ? ` w:leader="${WORD_LEADERS[leader]}"` : ""}`,
    })),
    ...(under ?? [])
      .filter(({ position }) => !own.some((stop) => stop.position === position))
      .map(({ position }) => ({ position, look: 'w:val="clear"' })),
  ].sort((a, b) => a.position - b.position);
  return `<w:tabs>${stops.map((stop) => `<w:tab ${stop.look} w:pos="${stop.position}"/>`).join("")}</w:tabs>`;
}

/** A heading, a list item and a quote have a format, but no alignment or indent of their own. */
export const formatOnly = ({ format }: Pick<Layout, "format">): Layout =>
  format === undefined ? {} : { format };

/** The properties of a text paragraph in the fixed order of w:pPr; "" when there is none. */
export function paragraphProperties(
  layout: Layout = {},
  own: { readonly style?: string; readonly numbering?: string } = {},
): string {
  const { align, definition, format = {}, indent } = layout;
  const style = own.style ?? layout.style?.key ?? (definition && DEFINITION_STYLES[definition]);
  const first = format.firstLineIndent;
  const left =
    indent === undefined
      ? undefined
      : INDENT_STEP * indent + (definition === "description" ? DESCRIPTION_LEFT : 0);
  const props =
    (style ? `<w:pStyle w:val="${style}"/>` : "") +
    flag("keepNext", format.keepWithNext) +
    flag("keepLines", format.keepTogether) +
    flag("pageBreakBefore", format.pageBreakBefore) +
    flag("widowControl", format.widowControl) +
    (own.numbering ?? "") +
    borders(format.border, layout.style?.layout.format?.border) +
    (format.shading
      ? `<w:shd w:val="clear" w:color="auto" w:fill="${hex(format.shading, "fill")}"/>`
      : "") +
    tabs(format.tabStops, layout.style?.layout.format?.tabStops) +
    element(
      "spacing",
      attribute("before", format.spaceBefore) +
        attribute("after", format.spaceAfter) +
        // Word counts a line in 240ths of single spacing, the document in percent.
        (format.lineSpacing === undefined
          ? ""
          : ` w:line="${Math.round(format.lineSpacing * 2.4)}" w:lineRule="auto"`),
    ) +
    element(
      "ind",
      attribute("left", left) +
        (first !== undefined && first < 0
          ? attribute("hanging", -first)
          : attribute("firstLine", first)),
    ) +
    (align ? `<w:jc w:val="${align === "justify" ? "both" : align}"/>` : "");
  return props === "" ? "" : `<w:pPr>${props}</w:pPr>`;
}

/** v5 §2.24: the student's own styles as styles of Word, so its list of styles has them all. */
export const ownStyles = (styles: readonly ExportStyle[] = []): string =>
  styles
    .map(({ key, name, layout, run }) => {
      const text =
        (run.bold ? "<w:b/>" : "") +
        (run.italic ? "<w:i/>" : "") +
        runFormat(run) +
        underlineOf(run);
      return `<w:style w:type="paragraph" w:customStyle="1" w:styleId="${key}"><w:name w:val="${xmlEscape(name)}"/><w:basedOn w:val="Normal"/><w:qFormat/>${paragraphProperties(layout)}${text ? `<w:rPr>${text}</w:rPr>` : ""}</w:style>`;
    })
    .join("");

/** The paragraph a horizontal rule is (v5 §2.35), named as LibreOffice names its own. */
export const RULE_STYLE = "HorizontalLine";

/** That style, only for a body that has a rule. */
export const ruleStyle = (body: string): string =>
  body.includes(`<w:pStyle w:val="${RULE_STYLE}"/>`)
    ? `<w:style w:type="paragraph" w:customStyle="1" w:styleId="${RULE_STYLE}"><w:name w:val="Horizontal Line"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="auto"/></w:pBdr></w:pPr></w:style>`
    : "";

/** The styles of a list of definitions, only for a body that has one. */
export function definitionStyles(body: string): string {
  const style = (id: string, name: string, props: string) =>
    body.includes(`<w:pStyle w:val="${id}"/>`)
      ? `<w:style w:type="paragraph" w:customStyle="1" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:qFormat/>${props}</w:style>`
      : "";
  return (
    style(
      DEFINITION_STYLES.term,
      "Definition Term",
      "<w:pPr><w:keepNext/></w:pPr><w:rPr><w:b/></w:rPr>",
    ) +
    style(
      DEFINITION_STYLES.description,
      "Definition Description",
      `<w:pPr><w:ind w:left="${DESCRIPTION_LEFT}"/></w:pPr>`,
    )
  );
}
