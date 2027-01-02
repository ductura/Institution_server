// LEKTA-IZVOZ-STIL (DAN-1678, attack plan Ductus#2090): the citations and the list of literature of
// a whole document as the sheet shows them, in one of the styles an institution can choose. Pure:
// the exports print this text and never format a citation themselves. A citation whose source is
// missing, or lacks a field the style needs, keeps its place with a mark; nothing is invented.
import {
  citedSourcesOf,
  type CanonicalDocumentV2,
  type CanonicalDocumentV3,
  type CitationNodeV5,
  type CitedSourceV5,
  type DocumentSourceV5,
  type RichDocument,
} from "../document/index.ts";
import { kindWordOf } from "./added-types.ts";
import { footnoteNotes, type CitationWords, type Cited } from "./footnote-notes.ts";
import {
  assignYearSuffixes,
  formatBibliographyEntry,
  formatCitationInText,
  formatNumericCitation,
  groupedCitation,
  locatorWord,
  sortBibliography,
} from "./format.ts";
import { specEntry, type LektaCitationPackage } from "./lekta/index.ts";
import { formatNumberedBibliographyEntry } from "./numbered.ts";
import type { CitationStyle } from "./style.ts";
import { PRINTED_STYLES, type PrintedStyleId } from "./styles.ts";
import { CitationInputError, type IncompleteSource } from "./types.ts";

export type PrintedCitation = {
  readonly text: string;
  /** True when the text belongs in a footnote of its own, at the place of the citation. */
  readonly footnote: boolean;
};

/** The groups of a list split by the type of the source, in their order (v5 §2.38). */
export const LITERATURE_GROUPS = ["books", "articles", "web", "other"] as const;
export type LiteratureGroup = (typeof LITERATURE_GROUPS)[number];

export type PrintedReferences = {
  /** One for every citation of the document, in its order, the ones inside footnotes too. */
  readonly citations: readonly PrintedCitation[];
  /** The list of literature: every cited source once, in the order of the style. */
  readonly entries: readonly string[];
  /** The same entries by group, without the empty ones; only when the work asks for the groups. */
  readonly groups?: readonly {
    readonly group: LiteratureGroup;
    readonly entries: readonly string[];
  }[];
};

export type CitingDocument = CanonicalDocumentV2 | CanonicalDocumentV3 | RichDocument;

type Inline = { readonly type: string; readonly content?: readonly Inline[] };
type Block = { readonly type: string; readonly children?: readonly (Block | Inline)[] };
type Place =
  | {
      readonly kind: "citation";
      readonly node: CitationNodeV5;
      readonly inNote: boolean;
      /** Another citation stands directly before it, with nothing between them. */
      readonly touches: boolean;
    }
  | { readonly kind: "footnote" };

/** Every citation and footnote in document order; the paragraphs of a box come in place. */
function placesOf(document: CitingDocument): Place[] {
  const places: Place[] = [];
  const read = (inline: readonly Inline[], inNote: boolean): void => {
    inline.forEach((node, index) => {
      if (node.type === "citation") {
        const touches = inline[index - 1]?.type === "citation";
        places.push({ kind: "citation", node: node as CitationNodeV5, inNote, touches });
      } else if (node.type === "footnote") {
        read(node.content ?? [], true);
        places.push({ kind: "footnote" });
      }
    });
  };
  for (const node of document.nodes as readonly Block[]) {
    const blocks = node.type === "box" ? (node.children as readonly Block[]) : [node];
    for (const block of blocks) read(block.children ?? [], false);
  }
  return places;
}

/** The text, or null when the source lacks a field the style needs. */
function formatted(format: () => string): string | null {
  try {
    return format();
  } catch (error) {
    if (error instanceof CitationInputError) return null;
    throw error;
  }
}

function printedSource(
  { id: _id, ...source }: DocumentSourceV5,
  words: CitationWords,
): IncompleteSource {
  const kindWord = kindWordOf(source, words.sourceKinds);
  return kindWord === undefined ? source : { ...source, kindWord };
}

/** "(Bell, 1973, cit. prema Autor, 2020)": the brackets of the style stay outside. */
function withVia(text: string, via: string | undefined, citedAfter: string): string {
  if (via === undefined || via.trim() === "") return text;
  const wrapped = /^([([])(.*)([)\]])$/s.exec(text);
  return wrapped
    ? `${wrapped[1]}${via}, ${citedAfter} ${wrapped[2]}${wrapped[3]}`
    : `${via}, ${citedAfter} ${text}`;
}

/** Citations that touch read as one bracket, "(Alfa, 2020; Beta, 1973)"; "[1]" and "[2]" stay apart. */
function joined(texts: readonly string[], touches: readonly boolean[], missing: string): string[] {
  const round = (text: string | undefined) =>
    text !== undefined && text !== missing && text.startsWith("(") && text.endsWith(")");
  const joins = texts.map(
    (text, index) => touches[index] === true && round(text) && round(texts[index - 1]),
  );
  return texts.map((text, index) => {
    const cut = joins[index + 1] === true ? text.slice(0, -1) : text;
    return joins[index] === true ? `; ${cut.slice(1)}` : cut;
  });
}

function groupOf({ type }: IncompleteSource): LiteratureGroup {
  switch (type) {
    case "book":
    case "chapter":
      return "books";
    case "article":
      return "articles";
    case "web":
      return "web";
    default:
      return "other";
  }
}

type Listed = {
  readonly entries: readonly string[];
  readonly groups?: PrintedReferences["groups"];
  readonly inText: (cited: CitedSourceV5) => string | null;
};

/** Numbers by first citation, in the text and in the list. */
function numbered(
  cited: ReadonlyMap<string, IncompleteSource>,
  style: CitationStyle,
  { incomplete, locators }: CitationWords,
  spec: LektaCitationPackage | null,
): Listed {
  const numbers = new Map<string, number>();
  const entries: string[] = [];
  // A list of a faculty with its own marker carries it on every line, the family's lines too.
  const marker = spec?.ishod === "custom-spec" ? spec.numeriranje?.referenceMarker : undefined;
  const marked = (entry: string, number: number) =>
    marker === undefined
      ? entry
      : `${marker.replace("{n}", String(number))} ${entry.slice(entry.indexOf(" ") + 1)}`;
  for (const [id, source] of cited) {
    const entry = formatted(() =>
      formatNumberedBibliographyEntry(numbers.size + 1, source, style, incomplete),
    );
    if (entry === null) continue;
    numbers.set(id, numbers.size + 1);
    entries.push((spec && specEntry(spec, source, numbers.size)) ?? marked(entry, numbers.size));
  }
  return {
    entries,
    inText: ({ sourceId, locator, locatorKind }) => {
      const number = numbers.get(sourceId);
      return number === undefined
        ? null
        : formatted(() =>
            formatNumericCitation(number, style, locator, locatorWord(locatorKind, locators)),
          );
    },
  };
}

/**
 * The list by author. `letters` gives works of one author and year the letters a and b, which the
 * text shows too; a note in the footnote system names the work, so its list has none.
 */
function byAuthor(
  cited: ReadonlyMap<string, IncompleteSource>,
  style: CitationStyle,
  letters: boolean,
  { incomplete, locators }: CitationWords,
  spec: LektaCitationPackage | null,
  grouped: boolean,
): Listed {
  const entryOf = (source: IncompleteSource) => formatBibliographyEntry(source, style, incomplete);
  // By id first, so that the letters do not depend on the order of the citations (as the sheet).
  const keyed = [...cited]
    .filter(([, source]) => formatted(() => entryOf(source)) !== null)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([id, source]) => ({ id, ...source }));
  // The letters also order works of one author and year, so the list without them reads the same.
  const ordered = sortBibliography(assignYearSuffixes(keyed)).map(({ yearSuffix, ...source }) =>
    letters && yearSuffix !== undefined ? { ...source, yearSuffix } : source,
  );
  const byId = new Map(ordered.map((source) => [source.id, source]));
  const printed = ordered.map((source) => ({
    group: groupOf(source),
    text: (spec && specEntry(spec, source)) ?? entryOf(source),
  }));
  const groups = LITERATURE_GROUPS.map((group) => ({
    group,
    entries: printed.filter((entry) => entry.group === group).map(({ text }) => text),
  })).filter(({ entries }) => entries.length > 0);
  return {
    ...(grouped
      ? { entries: groups.flatMap(({ entries }) => entries), groups }
      : { entries: printed.map(({ text }) => text) }),
    inText: ({ sourceId, locator, locatorKind, suppressAuthor }) => {
      const source = byId.get(sourceId);
      return source === undefined
        ? null
        : formatted(() =>
            formatCitationInText(source, style, locator, incomplete, {
              locatorWord: locatorWord(locatorKind, locators),
              suppressAuthor,
            }),
          );
    },
  };
}

/**
 * The sources by first citation, without the ones the document does not have, then those the
 * student lists though nothing cites them, in the order of the document.
 */
function citedSources(
  document: CitingDocument,
  places: readonly Place[],
  uncited: readonly string[],
  words: CitationWords,
): Map<string, IncompleteSource> {
  const byId = new Map(document.sources.map((source) => [String(source.id), source]));
  const cited = new Map<string, IncompleteSource>();
  for (const place of places) {
    if (place.kind !== "citation") continue;
    for (const { sourceId } of citedSourcesOf(place.node)) {
      const source = byId.get(sourceId);
      if (source !== undefined && !cited.has(source.id))
        cited.set(source.id, printedSource(source, words));
    }
  }
  for (const source of document.sources)
    if (uncited.includes(source.id) && !cited.has(source.id))
      cited.set(source.id, printedSource(source, words));
  return cited;
}

/** Every citation in the footnote system: a note of its own, or text of the note it stands in. */
function inFootnotes(
  places: readonly Place[],
  cited: ReadonlyMap<string, IncompleteSource>,
  style: CitationStyle,
  words: CitationWords,
): PrintedCitation[] {
  const known = new Map(
    [...cited].filter(
      ([, source]) =>
        formatted(() => formatBibliographyEntry(source, style, words.incomplete)) !== null,
    ),
  );
  const notes = footnoteNotes(style, words, known);
  return places.flatMap((place) => {
    if (place.kind === "footnote") {
      notes.plain();
      return [];
    }
    const [first, ...also] = citedSourcesOf(place.node).map((cited): Cited => ({
      ...cited,
      source: known.get(cited.sourceId) ?? null,
    }));
    return [
      place.inNote
        ? { text: notes.inNote(first!, ...also), footnote: false }
        : { text: notes.note(first!, ...also), footnote: true },
    ];
  });
}

/** Whether the document cites anything, in its text, a box or a note. */
export function hasCitations(document: CitingDocument): boolean {
  return placesOf(document).some((place) => place.kind === "citation");
}

/** The sources of the document no citation names, in its order (ED-POB-106). */
export function uncitedSourceIds(document: CitingDocument): string[] {
  const cited = new Set<string>(
    placesOf(document).flatMap((place) =>
      place.kind === "citation" ? citedSourcesOf(place.node).map(({ sourceId }) => sourceId) : [],
    ),
  );
  return document.sources.map(({ id }) => String(id)).filter((id) => !cited.has(id));
}

/** `uncited` names the sources that are listed though nothing cites them. */
export function printedReferences(
  document: CitingDocument,
  styleId: PrintedStyleId,
  words: CitationWords,
  uncited: readonly string[] = [],
  spec: LektaCitationPackage | null = null,
): PrintedReferences {
  const style = PRINTED_STYLES[styleId];
  const places = placesOf(document);
  const cited = citedSources(document, places, uncited, words);
  // A list in the order of the citations has its numbers, so it is never split.
  const grouped = "bibliographyGroups" in document && document.bibliographyGroups === "sourceType";
  if (styleId === "fusnote") {
    const { entries, groups } = byAuthor(cited, style, false, words, spec, grouped);
    return {
      citations: inFootnotes(places, cited, style, words),
      entries,
      ...(groups && { groups }),
    };
  }
  const list =
    style.style === "numeric"
      ? numbered(cited, style, words, spec)
      : byAuthor(cited, style, true, words, spec, grouped);
  const inText = places.filter((place) => place.kind === "citation");
  const texts = joined(
    inText.map(({ node }) => {
      const parts = citedSourcesOf(node).map((cited) => {
        const text = list.inText(cited);
        return text === null
          ? { text: words.missingSource }
          : { ...cited, text: withVia(text, cited.via, words.citedAfter) };
      });
      return groupedCitation(parts, style);
    }),
    inText.map(({ touches }) => touches),
    words.missingSource,
  );
  return {
    citations: texts.map((text) => ({ text, footnote: false })),
    entries: list.entries,
    ...(list.groups && { groups: list.groups }),
  };
}
