// The words of a citation in the footnote system, as the web shows them (INVENTAR-editor §8, web
// packages/editor-core/src/document/citation/footnote-notes.ts): the first citation in full, "Ibid."
// directly after its own note, later "Autor, nav. dj.", and "cit. prema" for a secondary source.
// LEKTA-IZVOZ-STIL (DAN-1678) adds what the sheet does not know: a citation inside a note of the
// student, which stays text of that note. Pure: nothing is stored.
import { formatBibliographyEntry, normalizePages } from "./format.ts";
import type { CitationStyle } from "./style.ts";
import type { Author, Source } from "./types.ts";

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
};

export type Cited = {
  readonly sourceId: string;
  /** Null when the source is not in the document or the style cannot format it. */
  readonly source: Source | null;
  readonly locator?: string | undefined;
  readonly via?: string | undefined;
};

function shortName(author: Author): string {
  return author.kind === "person"
    ? author.family.trim()
    : author.acronym?.trim() || author.name.trim();
}

function authorsShort(source: Source, style: CitationStyle): string {
  const names = source.authors.map(shortName);
  const t = style.inText;
  if (names.length > t.maxNamedAuthors) return `${names[0]}${t.manyAuthorsSuffix}`;
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")}${t.twoAuthorsJoiner}${names[names.length - 1]}`;
}

const ended = (text: string): string => (text.endsWith(".") ? text : `${text}.`);

/**
 * The notes of one document, asked in its order. Year suffixes are not given here: a note shows
 * the record as stored, as on the sheet.
 */
export function footnoteNotes(style: CitationStyle, words: CitationWords) {
  const seen = new Set<string>();
  let previous: string | undefined;

  const withPage = (text: string, locator: string | undefined): string => {
    if (locator === undefined || locator === "") return text;
    // A whitespace-only locator is valid in a document; as elsewhere it is shown as stored.
    const shown = locator.trim() === "" ? locator : normalizePages(locator, style);
    return `${text}, ${words.pages} ${shown}`;
  };
  /** The source in full the first time, then short; with `via` after the work it is cited from. */
  const named = ({ sourceId, locator, via }: Cited, source: Source): string => {
    const text = seen.has(sourceId)
      ? `${authorsShort(source, style)}, ${words.workCited}`
      : formatBibliographyEntry(source, style).replace(/\.$/, "");
    seen.add(sourceId);
    return withPage(via ? `${via}, ${words.citedAfter}: ${text}` : text, locator);
  };

  return {
    /** The text of the note a citation in the body stands for. */
    note(cited: Cited): string {
      const { sourceId, source, locator, via } = cited;
      if (source === null) {
        previous = undefined;
        return words.missingSourceNote;
      }
      const again = previous === sourceId && !via;
      previous = via ? undefined : sourceId;
      return ended(again ? withPage(words.ibid, locator) : named(cited, source));
    },
    /** A citation inside a note of the student: never "Ibid.", and no period of its own. */
    inNote(cited: Cited): string {
      return cited.source === null ? words.missingSourceNote : named(cited, cited.source);
    },
    /** A note of the student stands between two citations. */
    plain(): void {
      previous = undefined;
    },
  };
}
