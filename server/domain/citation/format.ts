import {
  completeSourceFields,
  isSourceType,
  missingSourceFields,
  type CitationLocatorKind,
} from "../document/index.ts";
import { addedDetails } from "./added-types.ts";
import { listComparer } from "./order.ts";
import type { CitationStyle } from "./style.ts";
import { CitationInputError, type Author, type IncompleteSource, type Person } from "./types.ts";

function required(value: string | undefined, field: string): string {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "") {
    throw new CitationInputError(`${field} is required`);
  }
  return trimmed;
}

/** Reads a field a style prints: `required`, or `optional` for a source that will carry the mark. */
export type ReadField = (value: string | undefined, field: string) => string;
const optional: ReadField = (value) => value?.trim() ?? "";

/** `optional` only when there is a mark to print and the source lacks a field of its type. */
export function fieldReader(source: IncompleteSource, incomplete: string | undefined): ReadField {
  if (incomplete !== undefined && missingSourceFields(source).length > 0) return optional;
  checkSource(source);
  return required;
}

/** The parts that are there, one space between them. */
export const spaced = (parts: readonly string[]): string => parts.filter(Boolean).join(" ");

export function publishedAt(source: IncompleteSource, read: ReadField): string {
  return [read(source.place, "place"), read(source.publisher, "publisher")]
    .filter(Boolean)
    .join(": ");
}

/** The entry, and the mark after it when the source lacks a field. */
export function marked(entry: string, read: ReadField, incomplete: string | undefined): string {
  return read === optional ? `${entry} ${incomplete}` : entry;
}

export function checkSource(source: IncompleteSource): void {
  const asked = completeSourceFields(source.type);
  // A type that does not ask for authors or a year (v5 §2.12.1) may lack them and be complete.
  if (source.authors === undefined ? asked.includes("authors") : source.authors.length === 0) {
    throw new CitationInputError("at least one author is required");
  }
  const year = source.year;
  if (
    year === undefined
      ? asked.includes("year")
      : !Number.isInteger(year) || year < 1000 || year > 9999
  ) {
    throw new CitationInputError("year must be a four-digit integer");
  }
  if (source.yearSuffix !== undefined && !/^[a-z]+$/.test(source.yearSuffix)) {
    throw new CitationInputError("yearSuffix must be lowercase letters");
  }
}

/**
 * A text that is nothing but pages: "str. 12", "str. 3, str. 9", "pp. 12-13", "12 i 15", "str. 12 i dalje".
 * The style prints its own word ("str.", "p." or none), so there the typed one goes and "str. 12" does
 * not become "str. str. 12". Next to anything else ("pogl. 3, str. 12") the word says what the number
 * is, and it stays. "S12" is a page of a supplement, not "s." and 12.
 */
const PAGE_WORD = /(?:(?:str|pp?|s)(?=[.: ])\.?|(?:stran(?:ic)?[aeu]|pages?)(?=[: ])) ?(?:: ?)?/iu
  .source;
const PAGE = /(?:[a-z]?\d+[a-z]?\.?|[ivxlcdm]+)(?![\p{L}\d.])/iu.source;
const BETWEEN_PAGES = /(?: ?[,;\-‐‑‒–—−] ?| (?:i|and) )/iu.source;
const AND_ON = /(?: ?(?:ff?\.?|i dalje|i sl\.))?/iu.source;
const NOT_INSIDE_A_WORD = /(?<![\p{L}\d.])/u.source;
const ONLY_PAGES = new RegExp(
  `^(?:${PAGE_WORD})?${PAGE}(?:${BETWEEN_PAGES}(?:${PAGE_WORD})?${PAGE})*${AND_ON}$`,
  "iu",
);
const WORDS_OF_PAGES = new RegExp(`${NOT_INSIDE_A_WORD}${PAGE_WORD}(?=${PAGE})`, "giu");
/** Longer than any list of pages; the patterns above read no more than this. */
const LONGEST_PAGES = 1000;

function withoutPageWords(pages: string): string {
  // White space is one space before the patterns, so none of them has a run of it to try again.
  const spaced = pages.replace(/\s+/gu, " ");
  if (spaced.length > LONGEST_PAGES || !ONLY_PAGES.test(spaced)) return pages;
  const bare = spaced.replace(WORDS_OF_PAGES, "");
  return bare === spaced ? pages : bare;
}

/** Page or page range; a hyphen or minus between numbers becomes the style's range dash. */
export function normalizePages(pages: string, style: CitationStyle): string {
  return withoutPageWords(required(pages, "pages"))
    .replace(/(?:(?<!\s)\s+)?[-‐‑‒—−]\s*/g, style.rangeDash)
    .replace(/(?:(?<!\s)\s+)?–\s*/g, style.rangeDash);
}

/**
 * The word before a locator of each kind (document v5 §2.13); interface text, so the caller brings
 * it from locales/. A page has the word of the style, as a locator without a kind.
 */
export type LocatorWords = Readonly<Record<Exclude<CitationLocatorKind, "page">, string>>;

/** The word of `kind`, or undefined where the style prints its own word for a page, or none. */
export function locatorWord(
  kind: CitationLocatorKind | undefined,
  words: LocatorWords | undefined,
): string | undefined {
  return kind === undefined || kind === "page" ? undefined : words?.[kind];
}

/** A locator as shown, with its word unless it already starts with it. One of white space only is shown as stored. */
export function shownLocator(locator: string, style: CitationStyle, word?: string): string {
  if (locator.trim() === "") return locator;
  const shown = normalizePages(locator, style);
  return word === undefined || shown.startsWith(word) ? shown : `${word} ${shown}`;
}

type Affixes = { readonly prefix?: string | undefined; readonly suffix?: string | undefined };
type Bracketed = Affixes & { readonly text: string };

/**
 * One citation from the texts of its sources (document v5 §2.13): `prefix` before and `suffix` after
 * each one, all in one bracket of the style, "(usp. Alfa, 2020: 3; Beta, 1973)". A single source
 * without either is its own text. The mark of a missing source loses only a bracket
 * that is also the style's.
 */
export function groupedCitation(parts: readonly Bracketed[], style: CitationStyle): string {
  const [first] = parts;
  if (first && parts.length === 1 && first.prefix === undefined && first.suffix === undefined)
    return first.text;
  const { open, close } = style.numeric ?? style.inText;
  const bare = (text: string) =>
    text.startsWith(open) && text.endsWith(close)
      ? text.slice(open.length, text.length - close.length)
      : text;
  const inner = parts.map(({ text, prefix, suffix }) => affixed(bare(text), { prefix, suffix }));
  return `${open}${inner.join("; ")}${close}`;
}

/** `prefix`, a space, the text, a comma and `suffix`; what is not there leaves nothing. */
export function affixed(text: string, { prefix, suffix }: Affixes): string {
  return `${prefix === undefined ? "" : `${prefix} `}${text}${suffix === undefined ? "" : `, ${suffix}`}`;
}

function joinList(items: readonly string[], lastJoiner: string): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")}${lastJoiner}${items[items.length - 1]}`;
}

/** Appends a period unless the text already ends with sentence punctuation. */
function sentence(text: string): string {
  return /[.?!]$/.test(text) ? text : `${text}.`;
}

function inTextName(author: Author): string {
  if (author.kind === "person") return required(author.family, "author family name");
  return author.acronym?.trim() || required(author.name, "organization name");
}

function yearLabel(source: IncompleteSource): string {
  return `${source.year}${source.yearSuffix ?? ""}`;
}

/** In-text citation, e.g. `(Becker, 2007: 9)`. Omit `page` when citing the work as a whole. */
export function formatInText(
  source: IncompleteSource,
  style: CitationStyle,
  page?: string,
): string {
  return inText(source, style, () =>
    page === undefined ? undefined : normalizePages(page, style),
  );
}

/**
 * In-text citation of a stored locator (contract document-schema-v2 §9.1). A
 * locator that `normalizePages` refuses because it is only white space (`" "`,
 * U+2028, U+2029) is valid in a document and is shown exactly as stored.
 * With `incomplete`, a source without authors is named by its title and the
 * mark stands where the year would; a type that asks for no year (v5 §2.12.1)
 * leaves nothing there, and then the work is always named. `shownAs` holds what v5 §2.13 adds: the
 * word of the locator, and that the text already names the author.
 */
export function formatCitationInText(
  source: IncompleteSource,
  style: CitationStyle,
  locator?: string,
  incomplete?: string,
  shownAs: ShownAs = {},
): string {
  const shown = () =>
    locator === undefined ? undefined : shownLocator(locator, style, shownAs.locatorWord);
  return inText(source, style, shown, incomplete, shownAs);
}

export type ShownAs = {
  readonly locatorWord?: string | undefined;
  readonly suppressAuthor?: boolean | undefined;
};

/** What divides the year from a locator with a word of its own: ", str. " of a style is then ", ". */
const withoutPageLabel = (separator: string): string => separator.replace(/\p{L}+\.? ?$/u, "");

function inText(
  source: IncompleteSource,
  style: CitationStyle,
  pages: () => string | undefined,
  incomplete?: string,
  { locatorWord: word, suppressAuthor }: ShownAs = {},
): string {
  fieldReader(source, incomplete);
  const t = style.inText;
  // TEH-18: a standard without authors is cited by its designation.
  const names = source.authors?.map(inTextName) ?? [
    ("standardNumber" in source && source.standardNumber) || source.title,
  ];
  const noYear = source.year === undefined && !completeSourceFields(source.type).includes("year");
  const year = source.year === undefined ? incomplete : yearLabel(source);
  const authors =
    names.length <= t.maxNamedAuthors
      ? joinList(names, t.twoAuthorsJoiner)
      : `${names[0]}${t.manyAuthorsSuffix}`;
  const shown = pages();
  const separator = word === undefined ? t.pageSeparator : withoutPageLabel(t.pageSeparator);
  const pagePart = shown === undefined ? "" : `${separator}${shown}`;
  if (noYear) return `${t.open}${authors}${pagePart}${t.close}`;
  const lead = suppressAuthor ? "" : `${authors}${t.authorYearSeparator}`;
  return `${t.open}${lead}${year}${pagePart}${t.close}`;
}

function listName(author: Author): string {
  if (author.kind === "person") {
    return `${required(author.family, "author family name")}, ${required(author.given, "author given name")}`;
  }
  const name = required(author.name, "organization name");
  const acronym = author.acronym?.trim();
  return acronym ? `${acronym} (${name})` : name;
}

function editorName(editor: Person): string {
  return `${required(editor.given, "editor given name")} ${required(editor.family, "editor family name")}`;
}

function formatDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  const date = match ? new Date(Date.UTC(+match[1]!, +match[2]! - 1, +match[3]!)) : undefined;
  if (
    !match ||
    !date ||
    date.getUTCMonth() !== +match[2]! - 1 ||
    date.getUTCDate() !== +match[3]!
  ) {
    throw new CitationInputError("accessed must be a valid YYYY-MM-DD date");
  }
  return `${+match[3]!}. ${+match[2]!}. ${match[1]!}.`;
}

const formatAccessed = (iso: string, label: string): string => `(${label} ${formatDate(iso)})`;

/** What follows the year; `title` is empty when the title already leads the entry. */
function body(
  source: IncompleteSource,
  style: CitationStyle,
  read: ReadField,
  title: string,
): string {
  const b = style.bibliography;
  const { type } = source;
  if (!isSourceType(type)) {
    const details = addedDetails(type, source, { date: formatDate, person: editorName }).join(", ");
    const link = source.url ?? "";
    const accessed = source.accessed && formatAccessed(source.accessed, b.accessedLabel);
    return spaced([title, details && sentence(details), link, accessed ?? ""]);
  }
  const pages = source.pages === undefined ? "" : normalizePages(source.pages, style);
  switch (type) {
    case "book":
      return spaced([title, ended(publishedAt(source, read))]);
    case "article": {
      const volume = source.volume?.trim();
      const issue = source.issue?.trim();
      const numbering = [volume, issue].filter(Boolean).join("/");
      const head = spaced([read(source.journal, "journal"), numbering]);
      return spaced([title, pages === "" ? head && sentence(head) : ended(withPages(head, pages))]);
    }
    case "chapter": {
      const editors = read(
        joinList((source.editors ?? []).map(editorName), b.authorJoiner),
        "editor",
      );
      const book = read(source.bookTitle, "book title");
      return spaced([
        title,
        editors || book ? b.inLabel : "",
        editors && `${editors} (${b.editorLabel})`,
        book && sentence(book),
        ended(withPages(publishedAt(source, read), pages)),
      ]);
    }
    case "web":
      return spaced([
        title,
        read(source.url, "url"),
        source.accessed === undefined && read === optional
          ? ""
          : formatAccessed(required(source.accessed, "accessed"), b.accessedLabel),
      ]);
  }
}

/** A period, unless there is nothing to end. */
const ended = (text: string): string => text && `${text}.`;
const withPages = (text: string, pages: string): string => [text, pages].filter(Boolean).join(": ");

/** The style whose list line is the ISO 690 name-year form; its in-text citation is the shared one. */
const ISO690_FACULTY = "iso690";

/** `NOVAK, Ivan`: ISO 690 writes the family name, or the organization, in capitals. */
function isoName(author: Author): string {
  const name = listName(author);
  if (author.kind !== "person") return name.toLocaleUpperCase("hr");
  const family = author.family.trim();
  return `${family.toLocaleUpperCase("hr")}${name.slice(family.length)}`;
}

function isoEditorName(editor: Person): string {
  return `${required(editor.given, "editor given name")} ${required(editor.family, "editor family name").toLocaleUpperCase("hr")}`;
}

/** As `body`, for ISO 690; a type only document v5 has keeps the order every style prints. */
function isoBody(
  source: IncompleteSource,
  style: CitationStyle,
  read: ReadField,
  title: string,
): string {
  const b = style.bibliography;
  const { type } = source;
  const led = title && sentence(title);
  if (!isSourceType(type)) return body(source, style, read, led);
  const pages = source.pages === undefined ? "" : normalizePages(source.pages, style);
  const paged = pages && `str. ${pages}`;
  switch (type) {
    case "book":
      return spaced([led, ended(publishedAt(source, read))]);
    case "article": {
      const volume = source.volume?.trim() ?? "";
      const issue = source.issue?.trim();
      const numbering = `${volume}${issue ? `(${issue})` : ""}`;
      const where = [numbering, paged].filter(Boolean).join(", ");
      const journal = read(source.journal, "journal");
      return spaced([led, journal && sentence(journal), where && sentence(where)]);
    }
    case "chapter": {
      const editors = read(
        joinList((source.editors ?? []).map(isoEditorName), b.authorJoiner),
        "editor",
      );
      const book = read(source.bookTitle, "book title");
      return spaced([
        led,
        editors || book ? b.inLabel : "",
        editors && `${editors} (${b.editorLabel}).`,
        book && sentence(book),
        ended([publishedAt(source, read), paged].filter(Boolean).join(", ")),
      ]);
    }
    case "web": {
      const url = read(source.url, "url");
      const accessed =
        source.accessed === undefined && read === optional
          ? ""
          : formatAccessed(required(source.accessed, "accessed"), b.accessedLabel).slice(1, -1);
      return spaced([
        title ? `${title} [online].` : "[online].",
        url && [b.availableLabel, url].filter(Boolean).join(": "),
        accessed && `[${accessed}]`,
      ]);
    }
  }
}

/** `NOVAK, Ivan, 2003. Naslov. ...`; without authors the title leads, as in the other styles. */
function isoEntry(source: IncompleteSource, style: CitationStyle, read: ReadField): string {
  const title = required(source.title, "title");
  const authors = joinList((source.authors ?? []).map(isoName), style.bibliography.authorJoiner);
  const lead = authors || title;
  const head = source.year === undefined ? sentence(lead) : `${lead}, ${yearLabel(source)}.`;
  return spaced([head, isoBody(source, style, read, authors ? title : "")]);
}

/** One bibliography entry, e.g. `Šiber, Ivan (2003) Politički marketing. Zagreb: Politička kultura.` */
export function formatBibliographyEntry(
  source: IncompleteSource,
  style: CitationStyle,
  incomplete?: string,
): string {
  const read = fieldReader(source, incomplete);
  if (style.faculty === ISO690_FACULTY) {
    return marked(isoEntry(source, style, read), read, incomplete);
  }
  const b = style.bibliography;
  const title = required(source.title, "title");
  const authors = joinList((source.authors ?? []).map(listName), b.authorJoiner);
  const year =
    source.year === undefined ? "" : `(${yearLabel(source)})${b.periodAfterYear ? "." : ""}`;
  // Without authors the title leads, before the year; without a year a period stands in its place.
  const entry = authors
    ? [year ? authors : sentence(authors), year, body(source, style, read, sentence(title))]
    : [year ? title : sentence(title), year, body(source, style, read, "")];
  return marked(spaced(entry), read, incomplete);
}

function numericOf(style: CitationStyle): NonNullable<CitationStyle["numeric"]> {
  if (style.numeric === undefined) throw new CitationInputError("the style is not numeric");
  return style.numeric;
}

/** `[3]`, `[3, str. 12]` or `[3, pogl. 2]`: the number of the source by first citation, then the locator. */
export function formatNumericCitation(
  number: number,
  style: CitationStyle,
  locator?: string,
  word?: string,
): string {
  const n = numericOf(style);
  // As formatCitationInText: a whitespace-only locator is valid and shown as stored.
  const page =
    locator === undefined || locator === ""
      ? ""
      : `${n.pageSeparator}${word === undefined ? n.pageLabel : ""}${shownLocator(locator, style, word)}`;
  return `${n.open}${number}${page}${n.close}`;
}

/** A list entry led by its number: `[3] ...` or `3. ...`. */
export function formatNumberedBibliographyEntry(
  number: number,
  source: IncompleteSource,
  style: CitationStyle,
  incomplete?: string,
): string {
  const marker = numericOf(style).listMarker === "bracket" ? `[${number}]` : `${number}.`;
  return `${marker} ${formatBibliographyEntry(source, style, incomplete)}`;
}

function sortKey(author: Author): string {
  return author.kind === "person"
    ? `${author.family} ${author.given}`
    : (author.acronym ?? author.name);
}

/** A source without authors stands in the list by its title, as it is printed. */
const sortKeys = (source: IncompleteSource): string[] =>
  source.authors?.map(sortKey) ?? [source.title];

function compareSources(
  a: IncompleteSource,
  b: IncompleteSource,
  inList: ReturnType<typeof listComparer>,
): number {
  const [x, y] = [sortKeys(a), sortKeys(b)];
  const length = Math.min(x.length, y.length);
  for (let i = 0; i < length; i++) {
    const byName = inList(x[i]!, y[i]!);
    if (byName !== 0) return byName;
  }
  if (x.length !== y.length) return x.length - y.length;
  // A source without a year comes after the dated ones.
  if (a.year !== b.year) return (a.year ?? Infinity) - (b.year ?? Infinity);
  return compareYearSuffixes(a.yearSuffix ?? "", b.yearSuffix ?? "");
}

/** `a` ... `z`, `aa`, `ab`, ...: shorter first, then by letter. */
function compareYearSuffixes(a: string, b: string): number {
  if (a.length !== b.length) return a.length - b.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The suffix at `index`: 0 is `a`, 25 is `z`, 26 is `aa`, 701 is `zz`, 702 is `aaa`. */
// The year suffixes a, b, …, z, aa, … (written out: no text is built from codes).
const LATIN_LETTERS = "abcdefghijklmnopqrstuvwxyz";

function yearSuffixAt(index: number): string {
  let suffix = "";
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) {
    suffix = LATIN_LETTERS.charAt((n - 1) % 26) + suffix;
  }
  return suffix;
}

/** Alphabetical by family name (Croatian collation), then chronological. Does not mutate the input. */
export function sortBibliography<T extends IncompleteSource>(sources: readonly T[]): T[] {
  const inList = listComparer();
  return [...sources].sort((a, b) => compareSources(a, b, inList));
}

/**
 * Gives works with the same authors and year the suffixes a, b, ... ordered by
 * title, continuing after z with aa, ab, ... (contract document-schema-v2 §4),
 * so it never throws. Suffixes already present are kept and never reused.
 * Does not mutate the input.
 */
export function assignYearSuffixes<T extends IncompleteSource>(sources: readonly T[]): T[] {
  const groupKey = (s: IncompleteSource) => `${sortKeys(s).join("|")}#${s.year}`;
  const groups = new Map<string, T[]>();
  for (const source of sources) {
    // No year, so no letter after it.
    if (source.year === undefined) continue;
    const key = groupKey(source);
    groups.set(key, [...(groups.get(key) ?? []), source]);
  }
  const suffixes = new Map<T, string>();
  const inList = listComparer();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const taken = new Set(group.flatMap((s) => (s.yearSuffix === undefined ? [] : [s.yearSuffix])));
    const unsuffixed = group
      .filter((s) => s.yearSuffix === undefined)
      .sort((x, y) => inList(x.title, y.title));
    let next = 0;
    for (const source of unsuffixed) {
      while (taken.has(yearSuffixAt(next))) next++;
      suffixes.set(source, yearSuffixAt(next++));
    }
  }
  return sources.map((s) => (suffixes.has(s) ? { ...s, yearSuffix: suffixes.get(s) } : s));
}
