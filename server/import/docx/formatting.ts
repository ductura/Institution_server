// The formatting of a DOCX that the content does not carry (UVOZ-IZOSTAVLJENO-SRV), counted by
// kind for the review of an import. Counted is what neither the review shows nor the import keeps:
// work.imports.post still stores document v2 (convert.ts), which reads a table as paragraphs, so
// the bold, italic, headings, list items and paragraphs of a cell are not lost. Only kinds and
// numbers, never text, a colour or a link target.
//
// A kind of text counts stretches: neighbouring runs of one paragraph that share it are one, as
// Word splits a stretch into runs of its own. How a text looks is read as Word reads it: from the
// run, else its character style, else its paragraph style, else the defaults of the file. The
// paragraph style of a heading or a quote is not counted, for the block has a look of its own; nor
// is the look the style of a link gives it. A quote in a footnote is plain text, so there its
// look counts. Hidden text always counts, for the content shows it. Size, indent and breaks count
// only when set in the text itself. The font, the spacing and the look of a table (borders,
// shading, its style) are not listed.
import { markV5Type } from "../../domain/index.ts";

import {
  childW,
  toggle,
  valOf,
  W_NS,
  type BlockKind,
  type ListKind,
  type ParagraphLayout,
  type Run,
  type TextRun,
} from "./convert.ts";
import type { OwnLook } from "./paragraph-styles.ts";
import { attributeOf, elementsOf, type XmlElement } from "./xml.ts";

/** Every kind, in the order of the answer (code unit order). The meanings are in the docs. */
export const FORMATTING_OMITTED_KINDS = [
  "alignment",
  "bold",
  "caps",
  "color",
  "fontSize",
  "headingLevel",
  "headingNumber",
  "hiddenText",
  "highlight",
  "indent",
  "italic",
  "lineBreak",
  "link",
  "listMarker",
  "pageBreak",
  "strikethrough",
  "subscript",
  "superscript",
  "symbol",
  "tab",
  "underline",
  "underlineStyle",
] as const;
export type FormattingKind = (typeof FORMATTING_OMITTED_KINDS)[number];
export type FormattingOmitted = { readonly kind: FormattingKind; readonly count: number };

const TOGGLES = ["b", "i", "strike", "dstrike", "caps", "smallCaps", "vanish"] as const;
type Toggle = (typeof TOGGLES)[number];
const TOGGLE_KINDS: Record<Toggle, FormattingKind> = {
  b: "bold",
  i: "italic",
  strike: "strikethrough",
  dstrike: "strikethrough",
  caps: "caps",
  smallCaps: "caps",
  vanish: "hiddenText",
};
const isToggle = (local: string): local is Toggle => (TOGGLES as readonly string[]).includes(local);

/** The other properties of a text; null is a property set to its plain value. */
const VALUES = ["underline", "color", "highlight", "shade", "script", "specVanish"] as const;
type Value = (typeof VALUES)[number];
type Look = Partial<Record<Toggle, boolean>> & Partial<Record<Value, FormattingKind | null>>;
type Style = { look: Look; alignment: string | undefined };
/** What one style element says itself; a link style ends the chain and says only if it hides. */
type OwnStyle = Style & { basedOn: string | undefined };

const LINK_STYLE = /^(?:followed ?hyperlink|hyperlink|(?:visited )?internet link)$/iu;
const NATURAL = new Set(["left", "start"]);
const INDENTS = ["left", "start", "right", "end", "firstLine", "hanging"].flatMap((name) => [
  name,
  `${name}Chars`,
]);
/** Steps along basedOn, as for the kind of a paragraph (convert.ts). */
const MAX_STYLE_STEPS = 20;

const paints = (value: string | undefined, plain: string) =>
  value !== undefined && !["auto", plain].includes(value.toLowerCase());

/** What the properties of one run or style set themselves. */
function lookOf(rPr: XmlElement | undefined): Look {
  const look: Look = {};
  if (rPr === undefined) return look;
  for (const child of elementsOf(rPr)) {
    if (child.ns !== W_NS) continue;
    const { local } = child;
    if (isToggle(local)) {
      look[local] = toggle(child);
      continue;
    }
    const value = valOf(child);
    if (local === "u") {
      const line = value ?? "single";
      look.underline = line === "none" ? null : line === "single" ? "underline" : "underlineStyle";
    } else if (local === "color") look.color = paints(value, "000000") ? "color" : null;
    else if (local === "highlight") look.highlight = value === "none" ? null : "highlight";
    else if (local === "shd")
      look.shade = paints(attributeOf(child, W_NS, "fill"), "ffffff") ? "highlight" : null;
    else if (local === "specVanish") look.specVanish = toggle(child) ? "hiddenText" : null;
    else if (local === "vertAlign")
      look.script = value === "superscript" || value === "subscript" ? value : null;
  }
  return look;
}

/** Of a look that does not count, whether it hides the text: the content shows that text. */
const hidingOf = ({ vanish, specVanish }: Look): Look => ({
  ...(vanish === undefined ? {} : { vanish }),
  ...(specVanish === undefined ? {} : { specVanish }),
});

const alignmentOf = (pPr: XmlElement | undefined) =>
  valOf(pPr === undefined ? undefined : childW(pPr, "jc"));

/** The property of a look that each mark of a paragraph style carries. */
const CARRIED_BY: Partial<Record<string, Toggle | Value>> = {
  bold: "b",
  italic: "i",
  smallCaps: "smallCaps",
  textColor: "color",
  underline: "underline",
};

/** A style without what the document keeps of it. */
function without(style: Style, carried: OwnLook): Style {
  const look = { ...style.look };
  for (const mark of carried.marks ?? []) {
    const name = CARRIED_BY[markV5Type(mark)];
    if (name !== undefined) delete look[name];
  }
  return { look, alignment: carried.align === undefined ? style.alignment : undefined };
}

/** The styles of the file: each element is read once and each chain is resolved once. */
function createStyles(root: XmlElement | null) {
  const elements = new Map<string, XmlElement>();
  let normal: string | undefined;
  for (const style of root === null ? [] : elementsOf(root)) {
    const id = attributeOf(style, W_NS, "styleId");
    if (style.ns !== W_NS || style.local !== "style" || id === undefined) continue;
    elements.set(id, style);
    const byDefault = attributeOf(style, W_NS, "default");
    if (
      attributeOf(style, W_NS, "type") === "paragraph" &&
      byDefault !== undefined &&
      ["1", "true", "on"].includes(byDefault)
    )
      normal = id;
  }
  const docDefaults = root === null ? undefined : childW(root, "docDefaults");
  const defaultOf = (outer: string, inner: string) => {
    const holder = docDefaults === undefined ? undefined : childW(docDefaults, outer);
    return holder === undefined ? undefined : childW(holder, inner);
  };
  /** What each style element says itself, read once however many styles are based on it. */
  const parts = new Map<string, OwnStyle | undefined>();
  const ownOf = (id: string): OwnStyle | undefined => {
    if (parts.has(id)) return parts.get(id);
    const element = elements.get(id);
    let own: OwnStyle | undefined;
    if (element !== undefined) {
      const look = lookOf(childW(element, "rPr"));
      own = LINK_STYLE.test(valOf(childW(element, "name")) ?? "")
        ? { look: hidingOf(look), alignment: undefined, basedOn: undefined }
        : {
            look,
            alignment: alignmentOf(childW(element, "pPr")),
            basedOn: valOf(childW(element, "basedOn")),
          };
    }
    parts.set(id, own);
    return own;
  };
  const known = new Map<string, Style>();
  const read = (id: string): Style => {
    const found = known.get(id);
    if (found !== undefined) return found;
    const result: Style = { look: {}, alignment: undefined };
    const seen = new Set<string>();
    let at: string | undefined = id;
    while (at !== undefined && seen.size < MAX_STYLE_STEPS && !seen.has(at)) {
      seen.add(at);
      const own = ownOf(at);
      if (own === undefined) break;
      // The nearer style wins, property by property.
      result.look = { ...own.look, ...result.look };
      result.alignment ??= own.alignment;
      at = own.basedOn;
    }
    known.set(id, result);
    return result;
  };
  return {
    of: (id: string | undefined): Style | undefined => (id === undefined ? undefined : read(id)),
    paragraph: (id: string | undefined): Style | undefined => {
      const named = id ?? normal;
      return named === undefined ? undefined : read(named);
    },
    defaults: {
      look: lookOf(defaultOf("rPrDefault", "rPr")),
      alignment: alignmentOf(defaultOf("pPrDefault", "pPr")),
    } satisfies Style,
  };
}

/** A private-use character is a symbol only in its font; the content keeps the code, not the font. */
const PRIVATE_USE = /\p{Co}/gu;
/**
 * Where a text stands. The review shows a cell and a footnote as plain text; the import keeps the
 * paragraphs of a cell with their kind and marks, and has no footnotes.
 */
export type Place = "body" | "cell" | "footnote";
const carries = ({ look = [] }: TextRun, type: string) =>
  look.some((mark) => markV5Type(mark) === type);
const hasText = (run: Run) =>
  "text" in run ? run.text.trim() !== "" : "formula" in run || "citation" in run;
export type Formatting = ReturnType<typeof createFormatting>;

export function createFormatting(root: XmlElement | null) {
  const styles = createStyles(root);
  let counts = new Map<FormattingKind, number>();
  /** The style of the open paragraph, as far as it counts. */
  let style: Style | undefined;
  const lose = (kind: FormattingKind, count = 1): void => {
    if (count > 0) counts.set(kind, (counts.get(kind) ?? 0) + count);
  };
  return {
    lose,
    /** Counts the symbols typed as text. */
    typed(text: string): void {
      lose("symbol", text.match(PRIVATE_USE)?.length ?? 0);
    },
    /**
     * Opens a paragraph; its runs are read next. A footnote has no quote to look like one. What
     * the paragraph's own style carries (`carried`) is not lost.
     */
    open(pPr: XmlElement | undefined, kind: BlockKind, footnote = false, carried?: OwnLook): void {
      const own = kind.kind === "heading" || (kind.kind === "quote" && !footnote);
      const id = valOf(pPr === undefined ? undefined : childW(pPr, "pStyle"));
      const named = styles.paragraph(id);
      style = own ? named && { look: hidingOf(named.look), alignment: undefined } : named;
      if (carried !== undefined && style !== undefined) style = without(style, carried);
    },
    /** The formatting a run shows, carried or not. */
    run(rPr: XmlElement | undefined): readonly FormattingKind[] {
      const look = lookOf(rPr);
      const named = styles.of(valOf(rPr === undefined ? undefined : childW(rPr, "rStyle")))?.look;
      const kinds = new Set<FormattingKind>();
      for (const name of TOGGLES) {
        // A toggle set in both styles is off again; one in the run itself is final.
        const inStyles = (style?.look[name] ?? false) !== (named?.[name] ?? false);
        if (look[name] ?? (inStyles || styles.defaults.look[name] === true))
          kinds.add(TOGGLE_KINDS[name]);
      }
      for (const name of VALUES) {
        const from = [look, named, style?.look, styles.defaults.look].find(
          (one) => one?.[name] !== undefined,
        );
        const kind = from?.[name];
        if (kind !== undefined && kind !== null) kinds.add(kind);
      }
      if (rPr !== undefined && childW(rPr, "sz") !== undefined) kinds.add("fontSize");
      return [...kinds];
    },
    /** A link whose text stayed: what it led to did not. */
    link(link: XmlElement, runs: readonly Run[]): void {
      const leads = link.attributes.some(({ local }) => local === "id" || local === "anchor");
      if (leads && runs.some(hasText)) lose("link");
    },
    /** What is set on the paragraph itself. */
    paragraph(
      pPr: XmlElement | undefined,
      runs: readonly Run[],
      carried: ParagraphLayout = {},
    ): void {
      if (pPr !== undefined) {
        // A break kept in the layout of the block is not lost.
        const kept = carried.layout?.pageBreakBefore === true;
        if (!kept && toggle(childW(pPr, "pageBreakBefore"))) lose("pageBreak");
        const section = childW(pPr, "sectPr");
        if (section !== undefined && valOf(childW(section, "type")) !== "continuous")
          lose("pageBreak");
      }
      if (!runs.some((run) => "text" in run && hasText(run))) return;
      const alignment = alignmentOf(pPr) ?? style?.alignment ?? styles.defaults.alignment;
      if (carried.align === undefined && alignment !== undefined && !NATURAL.has(alignment))
        lose("alignment");
      const indent = pPr === undefined ? undefined : childW(pPr, "ind");
      const dropped = (name: string) => {
        if (name === "left" || name === "start") return carried.indent === undefined;
        if (name !== "firstLine" && name !== "hanging") return true;
        return carried.layout?.firstLineIndent === undefined;
      };
      if (
        indent !== undefined &&
        INDENTS.some((name) => Number(attributeOf(indent, W_NS, name) ?? 0) !== 0 && dropped(name))
      )
        lose("indent");
    },
    /** Counts what the text of a read paragraph loses in both the review and the import. */
    text(kind: BlockKind | ListKind, runs: readonly Run[], place: Place): void {
      if (!runs.some(hasText)) return;
      if (kind.kind === "heading") {
        if (place === "footnote" || kind.deep) lose("headingLevel");
        if (kind.numbered) lose("headingNumber");
      } else if (kind.kind === "quote") {
        if (kind.numbered) lose("listMarker");
      } else if (
        // The import keeps an item of a cell as a bullet: only its number is lost.
        (place === "cell" && kind.kind === "orderedItem") ||
        (place === "footnote" && kind.kind !== "paragraph")
      )
        lose("listMarker");
      let before: readonly FormattingKind[] = [];
      for (const run of runs) {
        if (!("text" in run) || !hasText(run)) continue;
        const lost = (run.formatting ?? []).filter(
          (one) =>
            !(
              (place !== "footnote" &&
                (one === "bold" || one === "italic") &&
                run.marks.includes(one)) ||
              (place === "body" &&
                ((one === "underline" &&
                  (run.underline === true || carries(run, "underlineStyle"))) ||
                  (one === "underlineStyle" && carries(run, "underlineStyle")) ||
                  (one === "strikethrough" && run.strike === true) ||
                  (one === "caps" && run.look?.includes("smallCaps")) ||
                  (one === "color" && carries(run, "textColor")) ||
                  (one === "highlight" && carries(run, "highlight")) ||
                  (one === "superscript" && run.script === "sup") ||
                  (one === "subscript" && run.script === "sub")))
            ),
        );
        for (const one of lost) if (!before.includes(one)) lose(one);
        before = lost;
      }
    },
    /** The counts so far; `restore` puts them back when a part is read again or left out whole. */
    save: () => new Map(counts),
    restore(saved: Map<FormattingKind, number>): void {
      counts = new Map(saved);
    },
    omitted: (): FormattingOmitted[] =>
      FORMATTING_OMITTED_KINDS.filter((kind) => counts.has(kind)).map((kind) => ({
        kind,
        count: counts.get(kind)!,
      })),
  };
}
