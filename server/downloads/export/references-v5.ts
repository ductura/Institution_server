import { continuesImageGroup } from "../../domain/index.ts";
import { appendixNumberer, captionCounter } from "./appendix.ts";
import type {
  CanonicalDocumentV5,
  CitationNodeV5,
  CitedSourceV5,
  DocumentSourceV5,
  PageSetup,
  SourceAuthor,
} from "../../domain/index.ts";
import {
  addedDetails,
  citedSourcesOf,
  isSourceType,
  kindWordOf,
  missingSourceFields,
} from "../../domain/index.ts";
import { printHeadingNumberer } from "./docx-pages.ts";
import type { ExportLabels } from "./model.ts";

function author(a: SourceAuthor): string {
  return a.kind === "person"
    ? `${a.family}, ${a.given}`
    : a.name + (a.acronym ? ` (${a.acronym})` : "");
}

/** What is there of the details; a source without all of its fields has the mark after them. */
function details(s: DocumentSourceV5, words: ExportLabels["citations"]["sourceKinds"]): string {
  const kindWord = kindWordOf(s, words);
  const source = kindWord === undefined ? s : { ...s, kindWord };
  const { type } = source;
  if (!isSourceType(type)) {
    const own = addedDetails(type, source, { date: (iso) => iso, person: author }).join(", ");
    return [own, s.url, s.accessed && `(${s.accessed})`].filter(Boolean).join(" ");
  }
  const where = [s.place, s.publisher].filter(Boolean).join(": ");
  switch (type) {
    case "book":
      return where;
    case "article":
      return [s.journal, s.volume, s.issue && `(${s.issue})`, s.pages].filter(Boolean).join(", ");
    case "chapter":
      return [s.editors?.map(author).join("; "), s.bookTitle, where, s.pages]
        .filter(Boolean)
        .join(", ");
    case "web":
      return [s.url, s.accessed && `(${s.accessed})`].filter(Boolean).join(" ");
  }
}

export type References = ReturnType<typeof referencesOf>;

// Static references, resolved before printing so that a target may follow its reference.
// Cite a source by number to avoid repeating unbounded author lists for every occurrence.
export function referencesOf(
  doc: CanonicalDocumentV5,
  labels: ExportLabels,
  layout?: PageSetup["layout"],
) {
  const targets = new Map<string, string>();
  const boxCounts = new Map<string, number>();
  const counters = [0, 0, 0];
  const printed = layout && printHeadingNumberer(layout.numberStart);
  const appendixOf = appendixNumberer(labels.appendix ?? "");
  const captions = captionCounter();
  let image = "";
  // A cross reference to any image of a group goes to the caption of the figure.
  const figureOf = new Map<string, string>();
  let figure = "";
  for (const [index, n] of doc.nodes.entries()) {
    const previous = doc.nodes[index - 1];
    if (n.type === "heading") {
      const appendix = appendixOf(n.level, n.appendix === true);
      captions.heading(n.level, appendix);
      if (appendix !== undefined) {
        targets.set(n.id, appendix);
      } else if (printed) {
        const text = n.children
          .map((r) => (r.type === "text" ? r.text : " "))
          .join("")
          .trim();
        targets.set(n.id, printed(n.level, text).reference);
      } else {
        counters[n.level - 1] = (counters[n.level - 1] ?? 0) + 1;
        counters.fill(0, n.level);
        targets.set(n.id, counters.slice(0, n.level).join("."));
      }
    } else if (n.type === "box" && n.kind !== "proof") {
      const count = (boxCounts.get(n.kind) ?? 0) + 1;
      boxCounts.set(n.kind, count);
      targets.set(n.id, `${labels.boxes[n.kind]} ${count}`);
    } else if (n.type === "table")
      targets.set(n.id, `${labels.table} ${captions.next("table").text}`);
    else if (n.type === "image") {
      if (continuesImageGroup(previous, n)) figureOf.set(n.id, figure);
      else {
        image = captions.next("image").text;
        figure = n.id;
      }
      targets.set(n.id, `${labels.image} ${image}`);
    } else if (n.type === "formula") targets.set(n.id, `(${captions.next("formula").text})`);
    else if (n.type === "codeBlock")
      targets.set(n.id, `${labels.listing} ${captions.next("listing").text}`);
  }
  const anchors = new Map([...targets.keys()].map((id, i) => [id, `_Ref${i + 1}`]));
  const sources = new Map(doc.sources.map((s) => [s.id, s]));
  const cited = new Map<string, number>();
  const entries: string[] = [];
  return {
    target: (id: string) => targets.get(id) ?? "[?]",
    /** The bookmark of a target in the DOCX; none for a missing target. */
    anchor: (id: string) => anchors.get(figureOf.get(id) ?? id),
    entries: () => entries,
    citation(c: CitationNodeV5): string {
      return `[${citedSourcesOf(c).map(one).join("; ")}]`;
    },
  };

  /** One cited source inside the brackets: its number, and what the citation says of it. */
  function one(c: CitedSourceV5): string {
    const s = sources.get(c.sourceId);
    if (s && !cited.has(s.id)) {
      const number = entries.length + 1;
      cited.set(s.id, number);
      const lead = [s.authors?.map(author).join("; "), s.year && `(${s.year})`]
        .filter(Boolean)
        .join(" ");
      const parts = [lead, s.title, details(s, labels.citations.sourceKinds)]
        .filter(Boolean)
        .join(". ");
      const mark = missingSourceFields(s).length > 0 ? ` ${labels.citations.incomplete}` : "";
      entries.push(`[${number}] ${parts}${mark}`);
    }
    const number = cited.get(c.sourceId) ?? "?";
    const { locators, pages } = labels.citations;
    const word = c.locatorKind && { page: pages, ...locators }[c.locatorKind];
    const locator = word && !c.locator!.startsWith(word) ? `${word} ${c.locator}` : c.locator;
    const text = `${c.via ? c.via + " → " : ""}${number}${locator ? ", " + locator : ""}`;
    return `${c.prefix ? c.prefix + " " : ""}${text}${c.suffix ? ", " + c.suffix : ""}`;
  }
}
