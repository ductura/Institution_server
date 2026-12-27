import {
  citedSourcesOf,
  type CanonicalDocumentV2,
  type CanonicalDocumentV3,
  type CitedSourceV5,
  type DocumentSourceV5,
  type SourceId,
} from "../document/schema.ts";
import {
  assignYearSuffixes,
  formatBibliographyEntry,
  formatCitationInText,
  formatNumericCitation,
  locatorWord,
  sortBibliography,
  type LocatorWords,
} from "./format.ts";
import { formatNumberedBibliographyEntry } from "./numbered.ts";
import type { CitationStyle } from "./style.ts";
import type { IncompleteSource } from "./types.ts";

/** What `deriveBibliography` reads: `nodes` as in v3, `sources` as in v5, whose records hold those of v2 to v4. */
type CitingNodes = {
  readonly nodes: (CanonicalDocumentV2 | CanonicalDocumentV3)["nodes"];
  readonly sources: readonly DocumentSourceV5[];
};

/** One entry: the cited source with its derived year suffix, and its text in the style. */
export type BibliographyEntry = {
  sourceId: SourceId;
  source: IncompleteSource;
  text: string;
  /** Numeric styles only: 1, 2, ... by first citation in the document. */
  number?: number;
};

/**
 * The bibliography of a document v2 (contract document-schema-v2 §4). It is
 * never stored; it is derived from `nodes` and `sources` each time.
 */
export type Bibliography = {
  entries: BibliographyEntry[];
  /** Cited sources that are not in `sources`: no entry, a visible count (§3.3). */
  orphanCitations: number;
};

type Keyed = IncompleteSource & { readonly sourceId: SourceId };

function compareIds(a: Keyed, b: Keyed): number {
  return a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0;
}

function withoutId({ id: _id, ...source }: DocumentSourceV5): IncompleteSource {
  return source;
}

/**
 * Derives the bibliography: every source cited at least once, once, with the
 * suffixes of `assignYearSuffixes`, in the order of `sortBibliography`.
 * Sources without a citation are left out. Pure and total for every document
 * the v2 validator accepts; the input is never mutated.
 *
 * Both helpers are stable, so ties (titles equal under collation, identical
 * records) would follow the order of first citation. The cited sources are
 * first ordered by `id`, which is unique, so the result depends on neither
 * the order of citations nor that of `sources` (§10 (e)).
 *
 * `incomplete` is the mark of a v5 source that lacks a field (contract
 * document-schema-v5 §2.12). Without it such a source is a CitationInputError.
 */
export function deriveBibliography(
  document: CitingNodes,
  style: CitationStyle,
  incomplete?: string,
): Bibliography {
  const byId = new Map(document.sources.map((source) => [source.id, source]));
  const cited = new Map<SourceId, Keyed>();
  let orphanCitations = 0;
  for (const node of document.nodes) {
    for (const child of node.children) {
      if (child.type !== "citation") continue;
      for (const { sourceId } of citedSourcesOf(child)) {
        const source = byId.get(sourceId);
        if (source === undefined) orphanCitations++;
        else if (!cited.has(source.id))
          cited.set(source.id, { ...withoutId(source), sourceId: source.id });
      }
    }
  }
  if (style.style === "numeric") {
    // Numbers follow the first citation of each source, in document order.
    const entries = [...cited.values()].map(({ sourceId, ...rest }, index) => {
      const source: IncompleteSource = rest;
      const number = index + 1;
      return {
        sourceId,
        source,
        number,
        text: formatNumberedBibliographyEntry(number, source, style, incomplete),
      };
    });
    return { entries, orphanCitations };
  }
  const ordered = sortBibliography(assignYearSuffixes([...cited.values()].sort(compareIds)));
  const entries = ordered.map(({ sourceId, ...rest }) => {
    const source: IncompleteSource = rest;
    return { sourceId, source, text: formatBibliographyEntry(source, style, incomplete) };
  });
  return { entries, orphanCitations };
}

/**
 * One cited source as shown, with the year suffix from `bibliography`
 * and the locator as `formatCitationInText` shows it. `undefined` for a
 * citation whose source is not in the bibliography (an orphan). `incomplete`
 * is the mark the bibliography was derived with, `words` those of the kinds
 * of locator of a v5 citation.
 */
export function formatCitation(
  citation: CitedSourceV5,
  bibliography: Bibliography,
  style: CitationStyle,
  incomplete?: string,
  words?: LocatorWords,
): string | undefined {
  const entry = bibliography.entries.find((e) => e.sourceId === citation.sourceId);
  if (entry === undefined) return undefined;
  const word = locatorWord(citation.locatorKind, words);
  if (style.style === "numeric")
    return formatNumericCitation(entry.number!, style, citation.locator, word);
  return formatCitationInText(entry.source, style, citation.locator, incomplete, {
    locatorWord: word,
    suppressAuthor: citation.suppressAuthor,
  });
}
