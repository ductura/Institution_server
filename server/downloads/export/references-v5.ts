import { continuesImageGroup } from "../../domain/index.ts";
import { boxCounter } from "./box-numbers.ts";
import {
  appendixNumberer,
  captionCounter,
  topChapterLevel,
  unnumberedChapters,
} from "./appendix.ts";
import type {
  CanonicalDocumentV5,
  CitationNodeV5,
  CitedSourceV5,
  CrossReferenceNodeV5,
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
import {
  headingAnchor,
  noteAnchor,
  numberAnchor,
  printReference,
  referenceUse,
  type ReferenceTarget,
} from "./reference-forms.ts";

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
  /** The numbers of the footnotes with an id, by the id in lower case. */
  noteNumbers: ReadonlyMap<string, number> = new Map(),
) {
  const use = referenceUse(doc);
  const targets = new Map<string, ReferenceTarget>();
  const named = (kind: "table" | "image" | "listing", label: string, number: string) =>
    ({ kind, full: `${label} ${number}`, number, apart: true }) as const;
  const boxNumber = boxCounter(labels.boxes);
  const counters = [0, 0, 0];
  const printed = layout && printHeadingNumberer(layout.numberStart);
  const appendixOf = appendixNumberer(labels.appendix ?? "");
  const unnumberedOf = unnumberedChapters();
  const top = topChapterLevel(doc.nodes);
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
      const unnumbered = unnumberedOf(n.level, n.unnumbered === true);
      if (appendix !== undefined) {
        const letter = appendix.slice(appendix.lastIndexOf(" ") + 1);
        targets.set(n.id, {
          // "Prilog A" has its own word, so only a chapter inside an appendix is shortened.
          kind: letter === appendix ? "heading" : "appendix",
          full: appendix,
          ...(letter === appendix ? { number: letter } : { number: letter, apart: true }),
        });
      } else if (printed || unnumbered) {
        const text = n.children
          .map((r) => (r.type === "text" ? r.text : " "))
          .join("")
          .trim();
        const reference = printed?.(n.level, text, unnumbered).reference ?? (text || "[?]");
        // A heading without a number is named by its title in every form.
        targets.set(n.id, {
          kind: "heading",
          full: reference,
          ...(reference === (text || "[?]") ? {} : { number: reference }),
        });
      } else {
        counters[n.level - 1] = (counters[n.level - 1] ?? 0) + 1;
        counters.fill(0, n.level);
        const number = counters.slice(top - 1, n.level).join(".");
        targets.set(n.id, { kind: "heading", full: number, number });
      }
    } else if (n.type === "box" && n.kind !== "proof") {
      const { name, number } = boxNumber(n);
      // A box without a number is named by its word and title in every form.
      targets.set(
        n.id,
        number === undefined
          ? { kind: "box", full: name }
          : { kind: "box", full: name, number: String(number), apart: true },
      );
    } else if (n.type === "table")
      targets.set(n.id, named("table", labels.table, captions.next("table").text));
    else if (n.type === "image") {
      if (continuesImageGroup(previous, n)) figureOf.set(n.id, figure);
      else {
        image = captions.next("image").text;
        figure = n.id;
      }
      targets.set(n.id, named("image", labels.image, image));
    } else if (n.type === "formula") {
      const number = captions.next("formula").text;
      targets.set(n.id, { kind: "formula", full: `(${number})`, number, apart: true });
    } else if (n.type === "codeBlock")
      targets.set(n.id, named("listing", labels.listing, captions.next("listing").text));
  }
  const anchors = new Map([...targets.keys()].map((id, i) => [id, `_Ref${i + 1}`]));
  /** The bookmark of a target in the DOCX; none for a missing target. */
  const anchor = (id: string) => anchors.get(figureOf.get(id) ?? id);
  const used = (ids: ReadonlySet<string>) => new Set([...ids].map((id) => figureOf.get(id) ?? id));
  const byNumber = used(use.numbers);
  const referred = new Set([...use.all].map((id) => id.toLowerCase()));
  const sources = new Map(doc.sources.map((s) => [s.id, s]));
  const cited = new Map<string, number>();
  const entries: string[] = [];
  return {
    reference({ targetId, form }: CrossReferenceNodeV5) {
      const note = noteNumbers.get(targetId.toLowerCase());
      const target: ReferenceTarget | undefined =
        targets.get(targetId) ??
        (note === undefined
          ? undefined
          : {
              kind: "footnote",
              full: `${labels.references?.footnote ?? ""} ${note}`.trim(),
              number: String(note),
            });
      return printReference(form, target, anchor(targetId), labels.references);
    },
    anchor,
    /** The bookmark of the number alone, when the work refers to this target by it. */
    numberAnchor(id: string) {
      const whole = anchor(id);
      return whole && targets.get(id)?.apart && byNumber.has(id) ? numberAnchor(whole) : undefined;
    },
    /** The bookmark of a whole heading, which has a page even without a number. */
    headingAnchor(id: string) {
      const whole = anchor(id);
      return whole && use.pages.has(id) ? headingAnchor(whole) : undefined;
    },
    noteAnchor: (id: string | undefined, number: number) =>
      id !== undefined && referred.has(id.toLowerCase()) ? noteAnchor(number) : undefined,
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
