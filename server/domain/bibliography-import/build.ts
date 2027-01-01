// From the neutral fields of one entry to a checked source record (or the reason it is refused).
import {
  SOURCE_TEXT_FIELD_MAX,
  SOURCE_TEXT_FIELD_MAX_V5,
  isWrittenSourceType,
  validateSources,
  type DocumentSource,
  type SourceTypeV5,
  type ValidationError,
} from "../document/index.ts";
import { cleanText, normalizeDoi, normalizeIsbn } from "./text.ts";
import type {
  Built,
  EntryRejection,
  ImportedEntry,
  Neutral,
  SourceDraft,
  SourceRecordDraft,
} from "./types.ts";

/** Kept when a file has no place or publisher: "bez mjesta", "bez nakladnika". */
export const NO_PLACE = "b. m.";
export const NO_PUBLISHER = "b. n.";
/** The id the check uses; the server gives the real one. */
const CHECK_ID = "00000000-0000-4000-8000-000000000000";

const refuse = (
  reason: EntryRejection["reason"],
  field?: string,
): Extract<Built<never>, { ok: false }> => ({
  ok: false,
  rejection: field === undefined ? { reason } : { reason, field },
});

const text = (value: string | undefined, max: number): string | undefined => {
  if (value === undefined) return undefined;
  const clean = cleanText(value);
  return clean === "" ? undefined : [...clean].length <= max ? clean : undefined;
};

/** A field given, but longer than a record holds: not to be mistaken for an absent one. */
const tooLong = (value: string | undefined, max: number): boolean =>
  value !== undefined && [...cleanText(value)].length > max;

/** The optional text fields each kind of record keeps (title and container are checked apart). */
const KEPT = {
  book: ["place", "publisher"],
  article: ["volume", "issue", "pages"],
  chapter: ["place", "publisher", "pages"],
  web: [],
} as const;

/** True when a text field the record would keep is given longer than it holds. */
function overlong(neutral: Neutral, kind: keyof typeof KEPT): boolean {
  const max = SOURCE_TEXT_FIELD_MAX;
  if (tooLong(neutral.title, max.title)) return true;
  if (kind === "article" && tooLong(neutral.container, max.journal)) return true;
  if (kind === "chapter" && tooLong(neutral.container, max.bookTitle)) return true;
  return KEPT[kind].some((field) => tooLong(neutral[field], max[field]));
}

/**
 * `today` is a calendar date (YYYY-MM-DD), used as the year of a source with none (it is then
 * `undated`) and as the access date of a web page with none.
 */
export function finish(given: Neutral, today: string): Built<ImportedEntry> {
  const neutral =
    given.seriesIsContainer === true
      ? { ...given, container: given.container ?? given.series }
      : given;
  if (neutral.kind === null) return refuse("unsupported_type");
  // Nothing is dropped: an entry that lost one of its people is refused, not saved shorter.
  if (neutral.lost === true) return refuse("invalid_record");
  // Nor is a field cut or left out because it is too long: the whole entry is refused.
  if (overlong(neutral, neutral.kind)) return refuse("invalid_record");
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
    kept: {
      draft,
      doi: normalizeDoi(neutral.doi),
      isbn: normalizeIsbn(neutral.isbn),
      undated,
    },
  };
}

/** The text fields each kind of v5 record keeps besides the title, by their name in `Neutral`. */
const KEPT_IN_RECORD = {
  book: ["place", "publisher"],
  article: ["volume", "issue"],
  chapter: ["place", "publisher"],
  web: [],
} as const;
const KEPT_IN_EVERY_RECORD = ["pages", "edition", "series"] as const;

/**
 * ED-POB-26-SRV: the entry as a source of document v5 (contract v5 §2.12). Only the title must be
 * there. A field the file does not have stays out: no place, publisher, year or access date is
 * made up, and the source is then incomplete. What the file has and the record cannot hold whole
 * (a name, a text over its limit, an address that is none) still refuses the entry, as in `finish`.
 */
export function finishRecord(neutral: Neutral): Built<SourceRecordDraft> {
  const { kind } = neutral;
  if (kind === null) return refuse("unsupported_type");
  const max = SOURCE_TEXT_FIELD_MAX_V5;
  const container = kind === "article" ? "journal" : kind === "chapter" ? "bookTitle" : undefined;
  const texts: RecordText[] = [
    ...(container === undefined
      ? []
      : [[container, neutral.container] as [typeof container, string]]),
    ...KEPT_IN_RECORD[kind].map((field): RecordText => [field, neutral[field]]),
  ];
  const own: Record<string, unknown> = {};
  if (kind === "chapter" && neutral.editors.length > 0) own.editors = neutral.editors;
  const url = neutral.url?.trim();
  if (kind === "web" && url !== undefined && url !== "") own.url = url;
  return recordOf(neutral, kind, texts, own);
}

/**
 * ED-FAK-04-SRV: as `finishRecord`, but an entry of a type only v5 has becomes a source of that
 * type, once such sources may be written (`written`). Until then it is read as it is today.
 */
export function finishEntry(
  neutral: Neutral,
  written: (type: SourceTypeV5) => boolean = isWrittenSourceType,
): Built<SourceRecordDraft> {
  const { added } = neutral;
  if (added === undefined || !written(added.type)) return finishRecord(neutral);
  if (added.lost) return refuse("invalid_record");
  const texts: RecordText[] = [];
  const own: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(added.own)) {
    if (typeof value === "string" && Object.hasOwn(SOURCE_TEXT_FIELD_MAX_V5, field))
      texts.push([field as RecordText[0], value]);
    else own[field] = value;
  }
  const url = neutral.url?.trim();
  if (url !== undefined && url !== "") own.url = url;
  const { datedYear } = added;
  return recordOf(
    datedYear === undefined ? neutral : { ...neutral, year: datedYear.year },
    added.type,
    texts,
    own,
  );
}

type RecordText = [field: keyof typeof SOURCE_TEXT_FIELD_MAX_V5, value: string | undefined];

/** The record of the type: what every source may have, and the given texts and fields of its own. */
function recordOf(
  neutral: Neutral,
  type: SourceTypeV5,
  texts: readonly RecordText[],
  own: Readonly<Record<string, unknown>>,
): Built<SourceRecordDraft> {
  if (neutral.lost === true || neutral.translatorLost === true) return refuse("invalid_record");
  const max = SOURCE_TEXT_FIELD_MAX_V5;
  const kept: Record<string, unknown> = { type };
  for (const [field, value] of [
    ["title", neutral.title] as RecordText,
    ...texts,
    ...KEPT_IN_EVERY_RECORD.map((one): RecordText => [one, neutral[one]]),
  ]) {
    if (tooLong(value, max[field])) return refuse("invalid_record");
    const clean = text(value, max[field]);
    if (clean !== undefined) kept[field] = clean;
  }
  if (kept.title === undefined) return refuse("missing_title");
  if (neutral.authors.length > 0) kept.authors = neutral.authors;
  if (neutral.year !== undefined) kept.year = neutral.year;
  if (neutral.translators.length > 0) kept.translator = neutral.translators;
  if (neutral.accessed !== undefined) kept.accessed = neutral.accessed;
  Object.assign(kept, own);
  const doi = normalizeDoi(neutral.doi);
  if (doi !== null) kept.doi = doi;
  const isbn = normalizeIsbn(neutral.isbn ?? neutral.serial);
  if (isbn !== null) kept.isbn = isbn;

  const errors: ValidationError[] = [];
  validateSources([{ ...kept, id: CHECK_ID }], errors, 5);
  // Checked just above.
  return errors.length > 0
    ? refuse("invalid_record")
    : { ok: true, kept: kept as SourceRecordDraft };
}

/** The record with the id the server chose. */
export const withId = (draft: SourceDraft, id: string): DocumentSource =>
  ({ ...draft, id }) as DocumentSource;
