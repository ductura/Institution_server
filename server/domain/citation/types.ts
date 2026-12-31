import type { DocumentSourceV5 } from "../document/index.ts";

export type Person = {
  kind: "person";
  family: string;
  given: string;
};

export type Organization = {
  kind: "organization";
  name: string;
  acronym?: string;
};

export type Author = Person | Organization;

type SourceBase = {
  authors: readonly Author[];
  year: number;
  /** "a", "b", ... when one author has several works in the same year. */
  yearSuffix?: string;
  title: string;
};

export type BookSource = SourceBase & {
  type: "book";
  place: string;
  publisher: string;
};

export type ArticleSource = SourceBase & {
  type: "article";
  journal: string;
  volume?: string;
  issue?: string;
  pages?: string;
};

export type ChapterSource = SourceBase & {
  type: "chapter";
  editors: readonly Person[];
  bookTitle: string;
  place: string;
  publisher: string;
  pages?: string;
};

export type WebSource = SourceBase & {
  type: "web";
  url: string;
  /** Access date as ISO `YYYY-MM-DD`; required by the FPZG style. */
  accessed: string;
};

export type Source = BookSource | ArticleSource | ChapterSource | WebSource;

/** The fields only the added types of v5 have (v5 §2.12.1), as the document holds them. */
type AddedFields = Omit<
  DocumentSourceV5,
  "id" | "authors" | "editors" | "translator" | "interviewer" | "thesisKind"
>;

/**
 * A source that may lack fields its type asks for (document v5 §2.12). Every
 * `Source` is one. The formatters refuse a missing field unless they are given
 * the mark of an incomplete source; then they leave it out and add the mark.
 */
export type IncompleteSource = AddedFields & {
  authors?: readonly Author[];
  yearSuffix?: string;
  editors?: readonly Person[];
  interviewer?: readonly Person[];
  /** The word for the kind of thesis or for an interview, from locales/. */
  kindWord?: string;
};

export class CitationInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CitationInputError";
  }
}
