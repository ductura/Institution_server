// The words of a citation in the footnote system, as the web shows them (INVENTAR-editor §8, web
// packages/editor-core/src/document/citation/footnote-notes.ts): the first citation in full, "Ibid."
// directly after its own note, later "Autor, nav. dj.", and "cit. prema" for a secondary source.
// LEKTA-IZVOZ-STIL (DAN-1678) adds what the sheet does not know: a citation inside a note of the
// student, which stays text of that note. Pure: nothing is stored.
import type { CitedSourceV5 } from "../document/index.ts";
import {
  affixed,
  formatBibliographyEntry,
  locatorWord,
  shownLocator,
  type LocatorWords,
} from "./format.ts";
import type { SourceKindWords } from "./added-types.ts";
import { join, shortWorkNames } from "./short-work-names.ts";
import type { CitationStyle } from "./style.ts";
import type { IncompleteSource } from "./types.ts";

/** The words around a citation; interface text, so the caller brings it from locales/. */
export type CitationWords = {
  /** "cit. prema" */
  readonly citedAfter: string;
  /** Stands in the text where a citation has no source to show, and in a note of its own. */
  readonly missingSource: string;
  readonly missingSourceNote: string;
  readonly ibid: string;
  readonly workCited: string;
  readonly pages: string;
  /** Before a locator of another kind than a page (document v5 §2.13): "pogl.", "čl.", "st.", "t." */
  readonly locators: LocatorWords;
  /** After a source that lacks a field its type asks for (document v5 §2.12). */
  readonly incomplete: string;
  /** In the entry of a thesis and an interview (document v5 §2.12.1). */
  readonly sourceKinds: SourceKindWords;
};

export type Cited = Readonly<Omit<CitedSourceV5, "sourceId">> & {
  readonly sourceId: string;
  /** Null when the source is not in the document or the style cannot format it. */
  readonly source: IncompleteSource | null;
};

const ended = (text: string): string => (text.endsWith(".") ? text : `${text}.`);

/**
 * The notes of one document, asked in its order. Year suffixes are not given here: a note shows
 * the record as stored, as on the sheet. `cited` holds every work the document cites, in notes too.
 * "Ibid." always means one work: only a citation in the text makes a note it can follow, and that note
 * holds nothing else, so neither a note of several sources nor one with a prefix takes or leaves it.
 * A note names the work, so `suppressAuthor` changes nothing here.
 */
export function footnoteNotes(
  style: CitationStyle,
  words: CitationWords,
  cited: ReadonlyMap<string, IncompleteSource>,
) {
  const names = shortWorkNames(cited, style);
  const seen = new Set<string>();
  let previous: string | undefined;

  const withPage = (text: string, { locator, locatorKind }: Cited): string => {
    if (locator === undefined || locator === "") return text;
    const word = locatorWord(locatorKind, words.locators);
    const shown = shownLocator(locator, style, word);
    return word === undefined ? `${text}, ${words.pages} ${shown}` : `${text}, ${shown}`;
  };
  const fully = (source: IncompleteSource): string =>
    formatBibliographyEntry(source, style, words.incomplete).replace(/\.$/, "");
  /** `text` names the work; with `via` after the work it is cited from. */
  const around = (text: string, cited: Cited): string =>
    affixed(
      withPage(cited.via ? `${cited.via}, ${words.citedAfter}: ${text}` : text, cited),
      cited,
    );
  /** The source in full the first time, then short. */
  const named = (cited: Cited, source: IncompleteSource): string => {
    const { sourceId } = cited;
    const text = seen.has(sourceId) ? join(names.get(sourceId)!, words.workCited) : fully(source);
    seen.add(sourceId);
    return around(text, cited);
  };
  /** Several sources in one note; a missing one keeps its place among them. */
  const together = (sources: readonly Cited[]): string =>
    sources
      .map((cited) =>
        cited.source === null
          ? words.missingSourceNote.replace(/\.$/, "")
          : named(cited, cited.source),
      )
      .join("; ");

  return {
    /** The text of the note a citation in the body stands for. */
    note(cited: Cited, ...also: readonly Cited[]): string {
      if (also.length > 0) {
        previous = undefined;
        return ended(together([cited, ...also]));
      }
      const { sourceId, source, prefix, via } = cited;
      if (source === null) {
        previous = undefined;
        return words.missingSourceNote;
      }
      const again = previous === sourceId && !via && prefix === undefined;
      previous = via || prefix !== undefined ? undefined : sourceId;
      return ended(again ? affixed(withPage(words.ibid, cited), cited) : named(cited, source));
    },
    /** A citation inside a note of the student: never "Ibid.", and no period of its own. */
    inNote(cited: Cited, ...also: readonly Cited[]): string {
      if (also.length > 0) return together([cited, ...also]);
      return cited.source === null ? words.missingSourceNote : named(cited, cited.source);
    },
    /**
     * A citation in a cell of a table: every source in full, in brackets, since a table is read
     * apart from the notes. It is no note, so the notes before and after it read as without it.
     */
    inCell(...sources: readonly Cited[]): string {
      const texts = sources.map((cited) =>
        cited.source === null
          ? words.missingSourceNote.replace(/\.$/, "")
          : around(fully(cited.source), cited),
      );
      return `(${texts.join("; ")})`;
    },
    /** A note of the student stands between two citations. */
    plain(): void {
      previous = undefined;
    },
  };
}
