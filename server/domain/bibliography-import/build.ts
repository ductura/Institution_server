// From the neutral fields of one entry to a checked source record (or the reason it is refused).
import {
  SOURCE_TEXT_FIELD_MAX,
  validateSources,
  type DocumentSource,
  type ValidationError,
} from "../document/index.ts";
import { cleanText, normalizeDoi, normalizeIsbn } from "./text.ts";
import type { EntryRejection, ImportedEntry, Neutral, SourceDraft } from "./types.ts";

/** Kept when a file has no place or publisher: "bez mjesta", "bez nakladnika". */
export const NO_PLACE = "b. m.";
export const NO_PUBLISHER = "b. n.";
/** The id the check uses; the server gives the real one. */
const CHECK_ID = "00000000-0000-4000-8000-000000000000";

type Built =
  | { readonly ok: true; readonly entry: ImportedEntry }
  | { readonly ok: false; readonly rejection: Omit<EntryRejection, "index"> };

const refuse = (reason: EntryRejection["reason"], field?: string): Built => ({
  ok: false,
  rejection: field === undefined ? { reason } : { reason, field },
});

const text = (value: string | undefined, max: number): string | undefined => {
  if (value === undefined) return undefined;
  const clean = cleanText(value);
  return clean === "" ? undefined : [...clean].length <= max ? clean : undefined;
};

/**
 * `today` is a calendar date (YYYY-MM-DD), used as the year of a source with none (it is then
 * `undated`) and as the access date of a web page with none.
 */
export function finish(neutral: Neutral, today: string): Built {
  if (neutral.kind === null) return refuse("unsupported_type");
  // Nothing is dropped: an entry that lost one of its people is refused, not saved shorter.
  if (neutral.lost === true) return refuse("invalid_record");
  const title = text(neutral.title, SOURCE_TEXT_FIELD_MAX.title);
  if (title === undefined) return refuse("missing_title");
  if (neutral.authors.length === 0) return refuse("missing_author");

  // Nothing is cut: more people than a record holds is a record that cannot be kept whole.
  if (neutral.authors.length > 50 || neutral.editors.length > 20) return refuse("invalid_record");
  const undated = neutral.year === undefined;
  const base = {
    authors: neutral.authors.slice(0, 50),
    year: neutral.year ?? Number(today.slice(0, 4)),
    title,
  };
  const optional = (field: "volume" | "issue" | "pages") => {
    const value = text(neutral[field], SOURCE_TEXT_FIELD_MAX[field]);
    return value === undefined ? {} : { [field]: value };
  };

  let draft: SourceDraft;
  switch (neutral.kind) {
    case "book":
      draft = {
        ...base,
        type: "book",
        place: text(neutral.place, SOURCE_TEXT_FIELD_MAX.place) ?? NO_PLACE,
        publisher: text(neutral.publisher, SOURCE_TEXT_FIELD_MAX.publisher) ?? NO_PUBLISHER,
      };
      break;
    case "article": {
      const journal = text(neutral.container, SOURCE_TEXT_FIELD_MAX.journal);
      if (journal === undefined) return refuse("missing_field", "journal");
      draft = {
        ...base,
        type: "article",
        journal,
        ...optional("volume"),
        ...optional("issue"),
        ...optional("pages"),
      };
      break;
    }
    case "chapter": {
      const bookTitle = text(neutral.container, SOURCE_TEXT_FIELD_MAX.bookTitle);
      if (bookTitle === undefined) return refuse("missing_field", "bookTitle");
      if (neutral.editors.length === 0) return refuse("missing_field", "editors");
      draft = {
        ...base,
        type: "chapter",
        editors: neutral.editors.slice(0, 20),
        bookTitle,
        place: text(neutral.place, SOURCE_TEXT_FIELD_MAX.place) ?? NO_PLACE,
        publisher: text(neutral.publisher, SOURCE_TEXT_FIELD_MAX.publisher) ?? NO_PUBLISHER,
        ...optional("pages"),
      };
      break;
    }
    case "web": {
      const url = neutral.url?.trim();
      if (url === undefined || url === "") return refuse("missing_field", "url");
      draft = { ...base, type: "web", url, accessed: neutral.accessed ?? today };
      break;
    }
  }

  const errors: ValidationError[] = [];
  validateSources([{ ...draft, id: CHECK_ID }], errors);
  if (errors.length > 0) return refuse("invalid_record");
  return {
    ok: true,
    entry: {
      draft,
      doi: normalizeDoi(neutral.doi),
      isbn: normalizeIsbn(neutral.isbn),
      undated,
    },
  };
}

/** The record with the id the server chose. */
export const withId = (draft: SourceDraft, id: string): DocumentSource =>
  ({ ...draft, id }) as DocumentSource;
