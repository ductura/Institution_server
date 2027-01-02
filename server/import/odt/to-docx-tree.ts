// The body of an ODT as the parts of a DOCX in memory, so the one converter of document v5
// (../docx/convert-v4.ts) reads both formats (ED-POB-101-SRV, 114, 116, 117, 121). Nothing is
// zipped or written: the result is a tree of WordprocessingML elements. What ODT never gives as text
// (ADR docs/adr/import-manifest-v2.md §2a) is not put into the tree at all: annotations with their
// authors, deleted text, and the fields that show a person. Pictures, drawings and text boxes stay
// as empty marks, so the converter counts them as left out.
import { MAX_EVIDENCE_SEGMENT_BYTES } from "../../domain/index.ts";
import type { ImportTraceV1 } from "../../contracts/index.ts";

import { attributeOf, elementsOf, walk, type DocxParts, type XmlElement } from "../docx/index.ts";

import {
  ContentTooLarge,
  MAX_SPACES,
  OFFICE_NS,
  PERSON_FIELDS,
  SKIPPED_TEXT,
  STYLE_NS,
  TABLE_NS,
  TEXT_NS,
} from "./convert.ts";
import { childOf, is, readLook, w, wholeOf } from "./docx-look.ts";
import { createOdtLists, type ListPlace } from "./docx-lists.ts";

const DRAW_NS = "urn:oasis:names:tc:opendocument:xmlns:drawing:1.0";
const XLINK_NS = "http://www.w3.org/1999/xlink";

/** Text elements that only hold text of the paragraph. */
const TRANSPARENT: ReadonlySet<string> = new Set(["ruby", "ruby-base", "meta"]);
/** Beside SKIPPED_TEXT: a script of the document, the reading above a word, marks of an index. */
const NEVER_TEXT: ReadonlySet<string> = new Set([
  "script",
  "ruby-text",
  "toc-mark",
  "toc-mark-start",
  "toc-mark-end",
  "user-index-mark",
  "user-index-mark-start",
  "user-index-mark-end",
  "alphabetical-index-mark",
  "alphabetical-index-mark-start",
  "alphabetical-index-mark-end",
]);
/** The containers of blocks that add nothing of their own. */
const SECTIONS: ReadonlySet<string> = new Set(["section", "index-body", "index-title"]);

type Props = ReadonlyMap<string, string>;
/** One paragraph while it is read. */
type Line = {
  readonly out: XmlElement[];
  /** The text so far ends with white space, or there is none yet: the next one collapses into it. */
  spaced: boolean;
};

export type OdtTree = {
  readonly parts: DocxParts;
  /** Counted here: the tree holds neither the comments nor the deleted text. */
  readonly traces: ImportTraceV1[];
};

/** What one more reading of the element costs: everything that stands in it. */
function weightOf(element: XmlElement): number {
  let weight = 0;
  for (const { attributes, children } of walk(element)) {
    weight += 1 + attributes.length;
    for (const child of children) if (typeof child === "string") weight += child.length;
  }
  return weight;
}

/** null when content.xml is not the content of a text document. */
export function toDocxTree(root: XmlElement, common: XmlElement | null): OdtTree | null {
  if (!is(root, OFFICE_NS, "document-content")) return null;
  const office = childOf(childOf(root, OFFICE_NS, "body"), OFFICE_NS, "text");
  if (office === undefined) return null;
  const look = readLook(root, common);
  const lists = createOdtLists(look.lists);
  const traces = { comment: 0, deletion: 0, insertion: 0 };
  const footnotes: XmlElement[] = [];
  /** Drawings met between paragraphs; they stand in the next one. */
  let loose: XmlElement[] = [];
  let breakNext = false;
  let started = false;
  let chars = 0;
  /** What the content will hold at least; more than one segment holds is refused while reading (L2). */
  const charge = (units: number) => {
    chars += units;
    if (chars > MAX_EVIDENCE_SEGMENT_BYTES) throw new ContentTooLarge();
  };

  // Reserve the same work as charging each copy, before allocating any repeated rows or cells.
  const copiesOf = (element: XmlElement, attribute: string) => {
    const count = Math.max(1, wholeOf(element, TABLE_NS, attribute, 1, 1_000_000));
    charge(3 * count + (count > 1 ? (count - 1) * weightOf(element) : 0));
    return count;
  };

  const graphicOf = (element: XmlElement): XmlElement => {
    let box = false;
    for (const part of walk(element))
      if (is(part, DRAW_NS, "text-box") || is(part, TEXT_NS, "p")) box = true;
    return w("r", {}, [w("drawing", {}, box ? [w("txbxContent")] : [])]);
  };

  const note = (element: XmlElement): XmlElement => {
    if (attributeOf(element, TEXT_NS, "note-class") === "endnote") return w("endnoteReference");
    const id = footnotes.length + 1;
    const holder = w("footnote", { id });
    footnotes.push(holder);
    const body = childOf(element, TEXT_NS, "note-body");
    if (body !== undefined) holder.children.push(...blocksOf(body, null));
    return w("footnoteReference", { id });
  };

  const inline = (element: XmlElement, line: Line, props: Props, inLink: boolean): void => {
    const run = (...children: XmlElement[]) =>
      line.out.push(w("r", {}, [w("rPr", {}, look.textProps(props, inLink)), ...children]));
    const write = (text: string) => {
      if (text === "") return;
      charge(text.length);
      run(w("t", {}, [text]));
    };
    for (const child of element.children) {
      if (typeof child === "string") {
        // ODF white space (§6.1.2): a run of it is one space, also across elements.
        const text = child.replace(/[ \t\r\n]+/gu, " ");
        write(line.spaced && text.startsWith(" ") ? text.slice(1) : text);
        if (text !== "") line.spaced = text.endsWith(" ");
        continue;
      }
      if (is(child, OFFICE_NS, "annotation")) {
        traces.comment += 1;
        continue;
      }
      if (child.ns === DRAW_NS) {
        line.out.push(graphicOf(child));
        line.spaced = false;
        continue;
      }
      if (child.ns !== TEXT_NS) continue;
      const { local } = child;
      if (local === "note") {
        line.out.push(w("r", {}, [note(child)]));
        line.spaced = false;
      } else if (local === "bookmark-start" || local === "bookmark-end") {
        // Only for the number our export puts before a heading; the reader drops every other one.
        const name = attributeOf(child, TEXT_NS, "name") ?? "";
        line.out.push(
          w(local === "bookmark-start" ? "bookmarkStart" : "bookmarkEnd", { name, id: name }),
        );
      } else if (SKIPPED_TEXT.has(local) || NEVER_TEXT.has(local)) {
        continue;
      } else if (PERSON_FIELDS.has(local) || local.startsWith("sender-")) {
        line.out.push(w("fldSimple"));
      } else if (local === "s") {
        write(" ".repeat(Math.max(1, wholeOf(child, TEXT_NS, "c", 1, MAX_SPACES))));
        line.spaced = false;
      } else if (local === "tab" || local === "line-break") {
        charge(1);
        run(w(local === "tab" ? "tab" : "br"));
        line.spaced = false;
      } else if (local === "span") {
        const name = attributeOf(child, TEXT_NS, "style-name");
        inline(child, line, look.textOver(props, name), inLink);
      } else if (TRANSPARENT.has(local)) {
        inline(child, line, props, inLink);
      } else {
        // A link keeps its text, never its target (K6); a field keeps its shown value.
        const link = local === "a";
        const out: XmlElement[] = [];
        const inner: Line = { out, spaced: line.spaced };
        inline(child, inner, props, inLink || link);
        line.spaced = inner.spaced;
        const target = link && attributeOf(child, XLINK_NS, "href") !== undefined;
        line.out.push(w(link ? "hyperlink" : "fldSimple", target ? { anchor: "link" } : {}, out));
      }
    }
  };

  const paragraph = (element: XmlElement, place: ListPlace | null): XmlElement => {
    charge(1);
    const style = look.paragraph(attributeOf(element, TEXT_NS, "style-name"));
    const heading = element.local === "h";
    const level = Math.max(1, wholeOf(element, TEXT_NS, "outline-level", 1, 9));
    const line: Line = { out: loose, spaced: true };
    loose = [];
    inline(element, line, style.text, false);
    // The page style of the first paragraph is the page the text starts on, not a break.
    const broken = breakNext || (style.newPage && started);
    breakNext = style.breakAfter;
    started = true;
    return w("p", {}, [
      w("pPr", {}, [
        ...style.props,
        ...(broken ? [w("pageBreakBefore")] : []),
        // Only text:h is a heading; level 9 is the text level of Word.
        w("outlineLvl", { val: heading ? level - 1 : 9 }),
        ...(place === null || heading
          ? []
          : [w("numPr", {}, [w("ilvl", { val: place.level }), w("numId", { val: place.id })])]),
      ]),
      ...line.out,
    ]);
  };

  const listOf = (element: XmlElement, outer: ListPlace | null): XmlElement[] => {
    const place = lists.open(element, outer);
    return elementsOf(element).flatMap((item) => {
      const numbered = is(item, TEXT_NS, "list-item");
      if (!numbered && !is(item, TEXT_NS, "list-header")) return [];
      if (numbered) lists.item(item, place);
      let first = numbered;
      return elementsOf(item).flatMap((child) => {
        if (is(child, TEXT_NS, "list")) return listOf(child, place);
        // What may stand before the first paragraph of an item without being one.
        if (is(child, TEXT_NS, "number") || is(child, TEXT_NS, "soft-page-break")) return [];
        // Only the first paragraph of an item has the number.
        const own = first && is(child, TEXT_NS, "p") ? { ...place } : null;
        first = false;
        return blockOf(child, own);
      });
    });
  };

  const tableOf = (table: XmlElement): XmlElement => {
    const rows: XmlElement[] = [];
    /** The cells that reach into the next rows, by their first column. */
    const spans = new Map<number, { rows: number; readonly width: number }>();
    const row = (element: XmlElement, header: boolean) => {
      const cells: XmlElement[] = [];
      let column = 0;
      for (const cell of elementsOf(element)) {
        const covered = is(cell, TABLE_NS, "covered-table-cell");
        if (!covered && !is(cell, TABLE_NS, "table-cell")) continue;
        const repeated = copiesOf(cell, "number-columns-repeated");
        for (let copy = 0; copy < repeated; copy += 1, column += 1) {
          const span = spans.get(column);
          if (covered) {
            if (span === undefined || span.rows === 0) continue;
            span.rows -= 1;
            cells.push(
              w("tc", {}, [
                w("tcPr", {}, [w("gridSpan", { val: span.width }), w("vMerge")]),
                w("p"),
              ]),
            );
            continue;
          }
          const width = Math.max(1, wholeOf(cell, TABLE_NS, "number-columns-spanned", 1, 1000));
          const height = Math.max(1, wholeOf(cell, TABLE_NS, "number-rows-spanned", 1, 100_000));
          spans.set(column, { rows: height - 1, width });
          const blocks = blocksOf(cell, null);
          cells.push(
            w("tc", {}, [
              w("tcPr", {}, [
                ...(width > 1 ? [w("gridSpan", { val: width })] : []),
                ...(height > 1 ? [w("vMerge", { val: "restart" })] : []),
              ]),
              ...(blocks.length === 0 ? [w("p")] : blocks),
            ]),
          );
        }
      }
      if (cells.length === 0) return;
      rows.push(w("tr", {}, [w("trPr", {}, header ? [w("tblHeader")] : []), ...cells]));
    };
    const read = (holder: XmlElement, header: boolean) => {
      for (const child of elementsOf(holder)) {
        if (child.ns !== TABLE_NS) continue;
        if (child.local === "table-row") {
          const repeated = copiesOf(child, "number-rows-repeated");
          for (let copy = 0; copy < repeated; copy += 1) {
            row(child, header);
          }
        } else if (child.local === "table-header-rows") read(child, true);
        else if (child.local === "table-rows" || child.local === "table-row-group")
          read(child, header);
      }
    };
    read(table, false);
    return w("tbl", {}, rows);
  };

  const blockOf = (child: XmlElement, place: ListPlace | null): XmlElement[] => {
    if (child.ns === DRAW_NS) {
      loose.push(graphicOf(child));
      return [];
    }
    if (is(child, OFFICE_NS, "annotation")) traces.comment += 1;
    if (is(child, TABLE_NS, "table")) return [tableOf(child)];
    if (child.ns !== TEXT_NS) return [];
    if (child.local === "p" || child.local === "h") return [paragraph(child, place)];
    if (child.local === "list") return listOf(child, null);
    if (SECTIONS.has(child.local) || child.local === "numbered-paragraph")
      return blocksOf(child, null);
    if (child.local === "tracked-changes") {
      // Each changed region is one deletion or one insertion; a format change is neither.
      for (const region of elementsOf(child)) {
        if (!is(region, TEXT_NS, "changed-region")) continue;
        if (childOf(region, TEXT_NS, "deletion") !== undefined) traces.deletion += 1;
        else if (childOf(region, TEXT_NS, "insertion") !== undefined) traces.insertion += 1;
      }
      return [];
    }
    // A table of contents or another index: its text as it was last made.
    const index = childOf(child, TEXT_NS, "index-body");
    return index === undefined ? [] : blocksOf(index, null);
  };
  const blocksOf = (container: XmlElement, place: ListPlace | null): XmlElement[] =>
    elementsOf(container).flatMap((child) => blockOf(child, place));

  const body = blocksOf(office, null);
  if (loose.length > 0) body.push(w("p", {}, loose));
  const pages = common === null ? undefined : childOf(common, OFFICE_NS, "master-styles");
  const headersFooters = (pages === undefined ? [] : elementsOf(pages))
    .flatMap(elementsOf)
    .filter(
      ({ ns, local, children }) =>
        ns === STYLE_NS &&
        /^(?:header|footer)(?:-left|-first)?$/u.test(local) &&
        children.length > 0,
    ).length;
  return {
    parts: {
      document: w("document", {}, [w("body", {}, body)]),
      styles: look.styles,
      comments: w(
        "comments",
        {},
        Array.from({ length: traces.comment }, () => w("comment")),
      ),
      footnotes: w("footnotes", {}, footnotes),
      numbering: lists.numbering(),
      headersFooters,
      image: () => null,
    },
    traces: (["comment", "deletion", "insertion"] as const)
      .filter((kind) => traces[kind] > 0)
      .map((traceKind) => ({ traceKind, count: traces[traceKind] })),
  };
}
