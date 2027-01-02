import {
  deriveBibliography,
  formatCitation,
  groupedCitation,
  type CitationStyle,
  type LocatorWords,
} from "../citation/index.ts";

import { citingBlocksOf, textBlockNodesV4 } from "./consumers-v4.ts";
import {
  citedSourcesOf,
  type CanonicalDocument,
  type CanonicalDocumentV2,
  type CanonicalDocumentV3,
  type CanonicalDocumentV4,
  type CanonicalDocumentV5,
  type InlineNodeV5,
} from "./schema.ts";

/**
 * One block of a document's text, in document order, without marks. The fast
 * path reader knows four kinds (F-150 point 1); `bulletItem` and `quote` are
 * not sent yet.
 */
export type TextBlock = { kind: "heading" | "paragraph" | "bulletItem" | "quote"; text: string };

/**
 * How a v2 citation is shown as text (contract §9.1): the in-text form of the
 * style, and `orphanMark` for a citation whose source is not in the document.
 * The caller supplies the mark, so no interface text lives in the domain.
 */
export type CitationRendering = { style: CitationStyle; orphanMark: string };

/**
 * A v3 citation with `via` (contract v3 §3.2) is shown with the original
 * first: `viaJoiner` (", cit. prema " in Croatian) stands between `via` and
 * the in-text form, inside the style's opening bracket. The caller supplies
 * it, like `orphanMark`.
 */
export type CitationRenderingV3 = CitationRendering & { viaJoiner: string };

/**
 * A v5 source may lack a field (contract v5 §2.12): `incompleteMark` stands in
 * its citation where the year would, as in the printed work.
 * `locatorWords` stand before a locator of a kind (§2.13).
 */
export type CitationRenderingV5 = CitationRenderingV3 & {
  incompleteMark: string;
  locatorWords: LocatorWords;
};

/**
 * The text of a document as blocks: a heading of any level is a heading, and
 * every other text block (a paragraph, a bullet list item from E1) is still a
 * paragraph until the server part of F-150 point 1. The fast path reader
 * refuses a whole response with a kind it does not know, so a new block type
 * of the editor must not reach it unmapped.
 *
 * A v2 citation is never dropped: it becomes its visible in-text form, or the
 * orphan mark, with the locator as stored. In v3 the same holds, with `via`
 * in front; a footnote and a cross reference add no characters to the body
 * text (contract v3 §8): their number and text are the interface's to show.
 * In v4 the paragraphs of a box come in place and a code block is a block
 * with its text; an inline formula adds no characters, and a table, image,
 * formula or page break is no text block (contract v4 §11). v5 is read as
 * v4: `align`, `indent` and `strike` add no characters (contract v5 §8), and
 * a citation of an incomplete source is shown with `incompleteMark`. A line
 * break of v5 is a line feed.
 */
/** Without a rendering a citation reads as nothing. */
export function textBlocksOf(
  document: CanonicalDocument | CanonicalDocumentV4 | CanonicalDocumentV5,
): TextBlock[];
export function textBlocksOf(
  document: CanonicalDocumentV2,
  rendering: CitationRendering,
): TextBlock[];
export function textBlocksOf(
  document: CanonicalDocumentV3,
  rendering: CitationRenderingV3,
): TextBlock[];
export function textBlocksOf(
  document: CanonicalDocumentV4,
  rendering: CitationRenderingV3,
): TextBlock[];
export function textBlocksOf(
  document: CanonicalDocumentV5,
  rendering: CitationRenderingV5,
): TextBlock[];
export function textBlocksOf(
  document:
    | CanonicalDocument
    | CanonicalDocumentV2
    | CanonicalDocumentV3
    | CanonicalDocumentV4
    | CanonicalDocumentV5,
  rendering?: CitationRendering | CitationRenderingV3 | CitationRenderingV5,
): TextBlock[] {
  const rich = document.schemaVersion === 4 || document.schemaVersion === 5;
  let text: (child: InlineNodeV5) => string = (child) =>
    child.type === "text" ? child.text : child.type === "hardBreak" ? "\n" : "";
  if (document.schemaVersion !== 1 && rendering !== undefined) {
    const { style, orphanMark } = rendering;
    const { incompleteMark: incomplete, locatorWords } =
      "incompleteMark" in rendering ? rendering : { incompleteMark: undefined };
    // In v4 the bibliography is read over the text blocks, with the paragraphs
    // of a box in place (contract v4 §11), and in v5 over the cells of tables too.
    const bibliography = deriveBibliography(
      rich
        ? ({ ...document, schemaVersion: 3, nodes: citingBlocksOf(document) } as never)
        : document,
      style,
      incomplete,
    );
    const joiner = "viaJoiner" in rendering ? rendering.viaJoiner : "";
    text = (child) => {
      if (child.type === "text") return child.text;
      if (child.type === "hardBreak") return "\n";
      if (child.type !== "citation") return "";
      const parts = citedSourcesOf(child).map((cited) => {
        const shown = formatCitation(cited, bibliography, style, incomplete, locatorWords);
        const text = withVia(shown ?? orphanMark, cited.via);
        return shown === undefined ? { text } : { ...cited, text };
      });
      return groupedCitation(parts, style);
    };
    const withVia = (shown: string, via: string | undefined): string => {
      if (via === undefined) return shown;
      const open = style.inText.open;
      return shown.startsWith(open)
        ? `${open}${via}${joiner}${shown.slice(open.length)}`
        : `${via}${joiner}${shown}`;
    };
  }
  const nodes = rich ? textBlockNodesV4(document) : document.nodes;
  return (nodes as readonly { type: string; children: readonly InlineNodeV5[] }[]).map((node) => ({
    kind: node.type === "heading" ? "heading" : "paragraph",
    text: node.children.map(text).join(""),
  }));
}
