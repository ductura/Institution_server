// CIT-IEEE-PROVJERA: the IEEE reference-list line. It has its own shape (initials before the family name,
// the year at the end, vol./no./pp., "[Online]. Available" for web sources), so it is a separate function
// and the shared formatter in ./format stays untouched: Vancouver and FPZG lines are byte-identical.
// The rules are written in our own words from the public IEEE Reference Guide (IEEE Author Center).
import { isSourceType } from "../document/index.ts";
import { addedDetails } from "./added-types.ts";
import { fieldReader, marked, normalizePages, publishedAt, spaced } from "./format.ts";
import type { CitationStyle } from "./style.ts";
import { CitationInputError, type Author, type IncompleteSource, type Person } from "./types.ts";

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

const listed = (parts: readonly string[]): string => parts.filter(Boolean).join(", ");

/** The IEEE line of one source, without the list number. */
export function formatIeeeBibliographyEntry(
  source: IncompleteSource,
  style: CitationStyle,
  incomplete?: string,
): string {
  const read = fieldReader(source, incomplete);
  const lead = source.authors === undefined ? "" : `${authorList(source.authors)}, `;
  const title = required(source.title, "title");
  const year = source.year === undefined ? "" : String(source.year);
  const pages = source.pages === undefined ? "" : pagesPart(source.pages, style);
  /** The quoted title and what is known after it. */
  const after = (rest: string): string =>
    marked(`${lead}${quoted(title, rest ? "," : ".")}${rest && ` ${rest}.`}`, read, incomplete);
  const online = (url: string | undefined, accessed: string | undefined): string[] => [
    url ? `${IEEE_LABELS.online} ${url}` : "",
    accessed ? `${IEEE_LABELS.accessed} ${accessedDate(accessed)}` : "",
  ];
  const { type } = source;
  if (!isSourceType(type)) {
    const details = addedDetails(type, source, { date: accessedDate, person: editorName });
    const parts = [listed([...details, year]), ...online(source.url, source.accessed)];
    return after(parts.filter(Boolean).join(". "));
  }
  switch (type) {
    case "book": {
      const rest = listed([publishedAt(source, read), year]);
      return marked(`${lead}${title}.${rest && ` ${rest}.`}`, read, incomplete);
    }
    case "article":
      return after(
        listed([
          read(source.journal, "journal"),
          source.volume?.trim() ? `${IEEE_LABELS.volume} ${source.volume.trim()}` : "",
          source.issue?.trim() ? `${IEEE_LABELS.issue} ${source.issue.trim()}` : "",
          pages,
          year,
        ]),
      );
    case "chapter": {
      const names = source.editors ?? [];
      const editors = read(joinNames(names.map(editorName)), "editor");
      const book = listed([
        read(source.bookTitle, "book title"),
        editors && `${editors}, ${names.length > 1 ? IEEE_LABELS.editors : IEEE_LABELS.editor}`,
      ]);
      const tail = listed([publishedAt(source, read), year, pages]);
      const inBook = book && `${IEEE_LABELS.in} ${book}`;
      // The label of the editors closes their part; the title of the book alone does not.
      return after(editors ? spaced([inBook, tail]) : listed([inBook, tail]));
    }
    case "web": {
      const url = read(source.url, "url");
      const accessed = read(source.accessed, "accessed");
      return after([year, ...online(url, accessed)].filter(Boolean).join(". "));
    }
  }
}
