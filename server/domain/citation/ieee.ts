// CIT-IEEE-PROVJERA: the IEEE reference-list line. It has its own shape (initials before the family name,
// the year at the end, vol./no./pp., "[Online]. Available" for web sources), so it is a separate function
// and the shared formatter in ./format stays untouched: Vancouver and FPZG lines are byte-identical.
// The rules are written in our own words from the public IEEE Reference Guide (IEEE Author Center).
import { normalizePages } from "./format.ts";
import type { CitationStyle } from "./style.ts";
import { CitationInputError, type Author, type Person, type Source } from "./types.ts";

/** Labels fixed by the style itself (not by the Croatian interface): they stay in English. */
const IEEE_LABELS = {
  volume: "vol.",
  issue: "no.",
  pages: "pp.",
  page: "p.",
  editor: "Ed.",
  editors: "Eds.",
  in: "in",
  online: "[Online]. Available:",
  accessed: "Accessed:",
  and: "and",
  etAl: "et al.",
} as const;

/** More than this many authors: only the first one is named, followed by "et al." */
const IEEE_MAX_NAMED_AUTHORS = 6;

const MONTHS = [
  "Jan.",
  "Feb.",
  "Mar.",
  "Apr.",
  "May",
  "Jun.",
  "Jul.",
  "Aug.",
  "Sep.",
  "Oct.",
  "Nov.",
  "Dec.",
] as const;

function required(value: string | undefined, field: string): string {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") throw new CitationInputError(`${field} is required`);
  return trimmed;
}

/** "Ana Marija" -> "A. M."; "Jean-Pierre" -> "J.-P."; an initial that already has a period is kept as one. */
function initials(given: string): string {
  return required(given, "author given name")
    .split(/\s+/)
    .map((word) =>
      word
        .split("-")
        .filter((part) => part !== "")
        .map((part) => `${Array.from(part)[0]!.toLocaleUpperCase("hr")}.`)
        .join("-"),
    )
    .join(" ");
}

function authorName(author: Author): string {
  if (author.kind === "person")
    return `${initials(author.given)} ${required(author.family, "author family name")}`;
  return required(author.name, "organization name");
}

function editorName(editor: Person): string {
  return `${initials(editor.given)} ${required(editor.family, "editor family name")}`;
}

/** "A", "A and B", "A, B, and C". */
function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names.join("");
  if (names.length === 2) return `${names[0]} ${IEEE_LABELS.and} ${names[1]}`;
  return `${names.slice(0, -1).join(", ")}, ${IEEE_LABELS.and} ${names[names.length - 1]}`;
}

function authorList(authors: readonly Author[]): string {
  const names = authors.map(authorName);
  return names.length > IEEE_MAX_NAMED_AUTHORS
    ? `${names[0]} ${IEEE_LABELS.etAl}`
    : joinNames(names);
}

function pagesPart(pages: string, style: CitationStyle): string {
  const normalized = normalizePages(pages, style);
  return `${normalized.includes(style.rangeDash) ? IEEE_LABELS.pages : IEEE_LABELS.page} ${normalized}`;
}

function accessedDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  const [, y, m, d] = match ?? [];
  const date = match ? new Date(Date.UTC(+y!, +m! - 1, +d!)) : undefined;
  if (!match || !date || date.getUTCMonth() !== +m! - 1 || date.getUTCDate() !== +d!) {
    throw new CitationInputError("accessed must be a valid YYYY-MM-DD date");
  }
  return `${MONTHS[+m! - 1]} ${+d!}, ${y}`;
}

/** Quoted title with the comma inside the quotes, as the style prints it; an end mark in the title is kept. */
function quoted(title: string, closing: "," | "."): string {
  return /[.?!]$/.test(title) ? `"${title}"` : `"${title}${closing}"`;
}

/** The IEEE line of one source, without the list number. */
export function formatIeeeBibliographyEntry(source: Source, style: CitationStyle): string {
  if (source.authors.length === 0) throw new CitationInputError("at least one author is required");
  if (!Number.isInteger(source.year) || source.year < 1000 || source.year > 9999) {
    throw new CitationInputError("year must be a four-digit integer");
  }
  const authors = authorList(source.authors);
  const title = required(source.title, "title");
  switch (source.type) {
    case "book":
      return `${authors}, ${title}. ${required(source.place, "place")}: ${required(source.publisher, "publisher")}, ${source.year}.`;
    case "article": {
      const parts = [
        required(source.journal, "journal"),
        source.volume?.trim() ? `${IEEE_LABELS.volume} ${source.volume.trim()}` : "",
        source.issue?.trim() ? `${IEEE_LABELS.issue} ${source.issue.trim()}` : "",
        source.pages === undefined ? "" : pagesPart(source.pages, style),
        String(source.year),
      ].filter((part) => part !== "");
      return `${authors}, ${quoted(title, ",")} ${parts.join(", ")}.`;
    }
    case "chapter": {
      if (source.editors.length === 0)
        throw new CitationInputError("at least one editor is required");
      const editors = `${joinNames(source.editors.map(editorName))}, ${source.editors.length > 1 ? IEEE_LABELS.editors : IEEE_LABELS.editor}`;
      const where = `${required(source.place, "place")}: ${required(source.publisher, "publisher")}`;
      const tail = [
        `${where}, ${source.year}`,
        ...(source.pages === undefined ? [] : [pagesPart(source.pages, style)]),
      ].join(", ");
      return `${authors}, ${quoted(title, ",")} ${IEEE_LABELS.in} ${required(source.bookTitle, "book title")}, ${editors} ${tail}.`;
    }
    case "web":
      return `${authors}, ${quoted(title, ",")} ${source.year}. ${IEEE_LABELS.online} ${required(source.url, "url")}. ${IEEE_LABELS.accessed} ${accessedDate(source.accessed)}.`;
  }
}
