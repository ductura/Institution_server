// The formatting of document v5 (docs/contracts/document-schema-v5.md §2.18, §2.21 and §3) as
// OpenDocument properties, the same values docx-format.ts writes for Word. What the document
// leaves out is not written, so a work without these fields keeps its bytes.
import {
  DOCUMENT_COLOR_HEX,
  type BlockLayout,
  type ParagraphDefinition,
} from "../../domain/index.ts";
import { DESCRIPTION_LEFT } from "./docx-format.ts";
import type { ExportBlock, ExportRun } from "./model.ts";

/** Twips as an ODF length in inches, four decimals so the same twips give the same text. */
export const inches = (twips: number): string => `${(twips / 1440).toFixed(4)}in`;

const attribute = (name: string, value: string | undefined): string =>
  value === undefined ? "" : ` ${name}="${value}"`;

const LINES = {
  single: "solid",
  double: "solid",
  dotted: "dotted",
  dashed: "dash",
  wavy: "wave",
} as const;

export function runFormatProps(r: ExportRun): string {
  return (
    (r.color ? attribute("fo:color", DOCUMENT_COLOR_HEX[r.color].text) : "") +
    (r.smallCaps ? ' fo:font-variant="small-caps"' : "") +
    (r.letterSpacing === undefined
      ? ""
      : attribute("fo:letter-spacing", `${r.letterSpacing / 20}pt`))
  );
}

export function underlineProps(r: ExportRun): string {
  const own = r.underlineStyle;
  if (!own && !r.underline && r.href === undefined) return "";
  return (
    attribute("style:text-underline-style", LINES[own?.style ?? "single"]) +
    (own?.style === "double" ? ' style:text-underline-type="double"' : "") +
    ' style:text-underline-width="auto"' +
    attribute(
      "style:text-underline-color",
      own?.color ? DOCUMENT_COLOR_HEX[own.color].text : "font-color",
    )
  );
}

const keep = (value: boolean | undefined): string | undefined =>
  value === undefined ? undefined : value ? "always" : "auto";

/**
 * The `layout` of a block. `own` is what the block has without it: its left indent and the indent
 * of its first line, which the document's `firstLineIndent` replaces.
 */
export function formatProps(
  format: BlockLayout = {},
  own: { readonly left?: number; readonly first?: number } = {},
  under?: BlockLayout["border"],
): string {
  const { border, firstLineIndent = own.first, lineSpacing, spaceAfter, spaceBefore } = format;
  const length = (twips: number | undefined) => (twips === undefined ? undefined : inches(twips));
  const line = border
    ? `${border.width / 8}pt ${border.style === "single" ? "solid" : border.style} ${border.color ? DOCUMENT_COLOR_HEX[border.color].text : "#000000"}`
    : undefined;
  const lines = widows(format.widowControl);
  return (
    attribute("fo:margin-left", length(own.left)) +
    attribute("fo:text-indent", length(firstLineIndent)) +
    attribute("fo:line-height", lineSpacing === undefined ? undefined : `${lineSpacing}%`) +
    attribute("fo:margin-top", length(spaceBefore)) +
    attribute("fo:margin-bottom", length(spaceAfter)) +
    (border?.sides ?? [])
      .map(
        (side) =>
          attribute(`fo:border-${side}`, line) + attribute(`fo:padding-${side}`, inches(80)),
      )
      .join("") +
    // As in the DOCX: the border of the paragraph stands in place of the whole border of its style.
    (border ? (under?.sides ?? []) : [])
      .filter((side) => !border?.sides.includes(side))
      .map((side) => ` fo:border-${side}="none"`)
      .join("") +
    attribute(
      "fo:background-color",
      format.shading ? DOCUMENT_COLOR_HEX[format.shading].fill : undefined,
    ) +
    attribute("fo:keep-together", keep(format.keepTogether)) +
    attribute("fo:keep-with-next", keep(format.keepWithNext)) +
    attribute("fo:widows", lines) +
    attribute("fo:orphans", lines)
  );
}

const ODF_LEADERS = {
  dots: 'style:leader-style="dotted" style:leader-text="."',
  dashes: 'style:leader-style="dash" style:leader-text="-"',
  line: 'style:leader-style="solid" style:leader-text="_"',
} as const;

/**
 * The tab stops (v5 §2.18). They stand in place of all stops of the style, as in the document.
 * LibreOffice counts a position from the indent `left` of the paragraph, the document from the
 * margin.
 */
export const tabStopsXml = (stops: BlockLayout["tabStops"], left = 0): string =>
  stops === undefined
    ? ""
    : `<style:tab-stops>${stops
        .map(
          ({ align, leader, position }) =>
            `<style:tab-stop style:position="${inches(position - left)}" style:type="${align === "decimal" ? "char" : align}"${align === "decimal" ? ' style:char=","' : ""}${leader ? ` ${ODF_LEADERS[leader]}` : ""}/>`,
        )
        .join("")}</style:tab-stops>`;

/** The paragraph a horizontal rule is (v5 §2.35): the name LibreOffice gives its own. */
export const RULE_PARENT = "Horizontal_20_Line";

/** That style, only for a work that has a rule. */
export const ruleStyleXml = (blocks: readonly ExportBlock[]): string =>
  blocks.some((b) => b.kind === "horizontalRule")
    ? `<style:style style:name="${RULE_PARENT}" style:display-name="Horizontal Line" style:family="paragraph" style:parent-style-name="Standard" style:next-style-name="Standard" style:class="html"><style:paragraph-properties fo:border-bottom="0.75pt solid #000000" fo:padding-bottom="0.02in"/></style:style>`
    : "";

const widows = (control: boolean | undefined): string | undefined =>
  control === undefined ? undefined : control ? "2" : "0";

/** The paragraph styles of a list of definitions, named as Word's (docx-format.ts). */
export const DEFINITION_PARENTS = {
  term: "Definition_20_Term",
  description: "Definition_20_Description",
} as const satisfies Record<ParagraphDefinition, string>;

/** Those styles, only for a work that has such a list. */
export function definitionStylesXml(blocks: readonly ExportBlock[]): string {
  const used = new Set(
    blocks.flatMap((b) =>
      b.kind === "paragraph"
        ? [b.definition]
        : b.kind === "box"
          ? (b.layouts ?? []).map((layout) => layout.definition)
          : [],
    ),
  );
  const style = (definition: ParagraphDefinition, name: string, props: string) =>
    used.has(definition)
      ? `<style:style style:name="${DEFINITION_PARENTS[definition]}" style:display-name="${name}" style:family="paragraph" style:parent-style-name="Standard">${props}</style:style>`
      : "";
  return (
    style(
      "term",
      "Definition Term",
      '<style:paragraph-properties fo:keep-with-next="always"/><style:text-properties fo:font-weight="bold"/>',
    ) +
    style(
      "description",
      "Definition Description",
      `<style:paragraph-properties fo:margin-left="${inches(DESCRIPTION_LEFT)}"/>`,
    )
  );
}
