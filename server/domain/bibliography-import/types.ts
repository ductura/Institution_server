import type { DocumentSource, SourcePerson } from "../document/index.ts";

/** The three file formats of a reference manager (Zotero, Mendeley). */
export const IMPORT_FORMATS = ["bibtex", "ris", "csl-json"] as const;
export type ImportFormat = (typeof IMPORT_FORMATS)[number];

/** At most as many entries in one file as a work may hold sources. */
export const MAX_IMPORT_ENTRIES = 500;
/**
 * The text of one import file, in UTF-16 units, derived from the widest export: 500 chapters, each
 * with 50 authors and 20 editors and every field at its longest (`SOURCE_TEXT_FIELD_MAX`, a DOI of
 * 300), all of astral characters (two units each) or of characters a format escapes to two units.
 * That file is 32 948 503 units in CSL JSON, the widest of the three formats (BibTeX 31 137 343,
 * RIS 30 915 499). The one longer escape is a tilde in BibTeX (`\textasciitilde{}`, 17 units);
 * an export over this limit is refused, never written, so every exported file can be imported
 * again (bibliography-import.test.ts, "the widest export").
 */
export const MAX_IMPORT_TEXT_LENGTH = 33_000_000;

/** A source record before the server gives it an id. */
export type SourceDraft = DocumentSource extends infer S
  ? S extends DocumentSource
    ? Omit<S, "id">
    : never
  : never;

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

/** What every parser hands to `finish`: loosely typed values of one entry. */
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
};

export type SourceAuthorLike = DocumentSource["authors"][number];

/** A source as it is exported: the record of a work source without its dates. */
export type ExportableSource = EntryExtras & { readonly record: DocumentSource };
