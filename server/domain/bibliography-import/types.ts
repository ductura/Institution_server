import type { AddedEntry } from "./added-read.ts";
import type { DocumentSource, DocumentSourceV5, SourcePerson } from "../document/index.ts";

/** The three file formats of a reference manager (Zotero, Mendeley). */
export const IMPORT_FORMATS = ["bibtex", "ris", "csl-json"] as const;
export type ImportFormat = (typeof IMPORT_FORMATS)[number];

/** At most as many entries in one file as a work may hold sources. */
export const MAX_IMPORT_ENTRIES = 500;
/**
 * The text of one file, in UTF-16 units: the most an import takes and the most an export may write
 * (a longer export is refused, not cut); the route's body limit is above it.
 */
export const MAX_IMPORT_TEXT_LENGTH = 2_000_000;

/** A source record before the server gives it an id. */
export type SourceDraft = DocumentSource extends infer S
  ? S extends DocumentSource
    ? Omit<S, "id">
    : never
  : never;

/** A source record of document v5 (contract v5 §2.12) before the server gives it an id. */
export type SourceRecordDraft = Omit<DocumentSourceV5, "id">;

/** What a work stores beside the record: the identifiers and the "no year" flag. */
export type EntryExtras = {
  readonly doi: string | null;
  readonly isbn: string | null;
  readonly undated: boolean;
};

export type ImportedEntry = EntryExtras & { readonly draft: SourceDraft };

/** Why one entry of a file was not taken. A closed set; no text of the entry is repeated. */
export type RejectionReason =
  | "missing_title"
  | "missing_author"
  | "missing_field"
  | "unsupported_type"
  | "invalid_record"
  /** The work already holds as many sources as it may; given by the route, not by a parser. */
  | "list_full";

export type EntryRejection = {
  /** The position of the entry in the file, from 0. */
  readonly index: number;
  readonly reason: RejectionReason;
  /** The name of the missing field, for `missing_field`. */
  readonly field?: string;
};

export type ParsedFile =
  | {
      readonly ok: true;
      readonly entries: readonly { readonly index: number; readonly entry: ImportedEntry }[];
      readonly rejected: readonly EntryRejection[];
    }
  | { readonly ok: false; readonly reason: "unreadable" | "too_many_entries" | "empty" };

/** A file read into the records of document v5: an entry that lacks a field is kept without it. */
export type ParsedRecords =
  | {
      readonly ok: true;
      readonly entries: readonly { readonly index: number; readonly draft: SourceRecordDraft }[];
      readonly rejected: readonly EntryRejection[];
    }
  | Extract<ParsedFile, { readonly ok: false }>;

/** One entry built into what the caller keeps, or the reason it is refused. */
export type Built<Kept> =
  | { readonly ok: true; readonly kept: Kept }
  | { readonly ok: false; readonly rejection: Omit<EntryRejection, "index"> };

/** What a parser reads of a file, each entry built by the caller's `build`. */
export type ReadFile<Kept> =
  | {
      readonly ok: true;
      readonly entries: readonly { readonly index: number; readonly kept: Kept }[];
      readonly rejected: readonly EntryRejection[];
    }
  | Extract<ParsedFile, { readonly ok: false }>;

/** What every parser hands to `finish` and `finishRecord`: loosely typed values of one entry. */
export type Neutral = {
  kind: "book" | "article" | "chapter" | "web" | null;
  /** A person of the entry could not be kept whole (a name too long, an editor that is no person). */
  lost?: boolean | undefined;
  title?: string | undefined;
  authors: SourceAuthorLike[];
  editors: SourcePerson[];
  year?: number | undefined;
  container?: string | undefined;
  volume?: string | undefined;
  issue?: string | undefined;
  pages?: string | undefined;
  publisher?: string | undefined;
  place?: string | undefined;
  url?: string | undefined;
  accessed?: string | undefined;
  doi?: string | undefined;
  isbn?: string | undefined;
  // Read by `finishRecord` only (document v5); `finish` takes an entry as if they were not there.
  series?: string | undefined;
  /** `finish` takes the series as the container of an entry that has none (CSL JSON). */
  seriesIsContainer?: boolean | undefined;
  edition?: string | undefined;
  translators: SourcePerson[];
  /** A translator could not be kept whole. */
  translatorLost?: boolean | undefined;
  /** A serial number that may be an ISBN or an ISSN (an article in RIS). */
  serial?: string | undefined;
  /** The entry as a type only v5 has; read by `finishEntry` only (ED-FAK-04-SRV). */
  added?: AddedEntry | undefined;
};

export type SourceAuthorLike = DocumentSource["authors"][number];

/**
 * A source as it is exported: the record of a work source without its dates, complete or not, with
 * its DOI and ISBN beside it. `undated` is true for a record that has no year.
 */
export type ExportableSource = EntryExtras & { readonly record: DocumentSourceV5 };
