// Small text helpers shared by the parsers and the writers. Pure: no I/O.
import { FORBIDDEN_CODE_POINT_RANGES, SOURCE_TEXT_FIELD_MAX_V5 } from "../document/index.ts";
import { isBounded } from "../text/index.ts";
import { LATEX } from "./latex.ts";
import type { SourceAuthorLike } from "./types.ts";

// Half of a surrogate pair goes with them: no document and no database takes it.
const FORBIDDEN = new RegExp(
  `[\\p{Surrogate}${FORBIDDEN_CODE_POINT_RANGES.map(
    ([a, b]) => `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`,
  ).join("")}]`,
  "gu",
);

// The marks and letters are code points in latex.ts, not text in code (local/no-hardcoded-text).
const ACCENTS: ReadonlyMap<string, string> = LATEX.accents;
const LETTERS: ReadonlyMap<string, string> = LATEX.letters;

// Every mark the patterns below match is in the table; an unknown one adds nothing.
const accent = (mark: string): string => ACCENTS.get(mark) ?? "";

// NFC writes at most four code points as one, so a longer text is over the limit of every field.
const MOST_CODE_POINTS = 4 * Math.max(...Object.values(SOURCE_TEXT_FIELD_MAX_V5));
const canFit = (text: string): boolean =>
  text.length <= MOST_CODE_POINTS || codePoints(cleanText(text)) <= MOST_CODE_POINTS;

/**
 * LaTeX to plain text: accents, special letters, escaped symbols and braces, in NFC. Text no field
 * holds stays as it is, so the length check of the record refuses the entry that would keep it.
 */
export function unLatex(raw: string): string {
  // A literal tilde is written \textasciitilde{} (a bare one is a space in LaTeX), a literal brace
  // \{ or \}, a literal backslash \textbackslash{}: each is kept through the pass as a marker that
  // the stripping of bare braces and commands below cannot touch. The markers themselves are never text.
  let text = raw
    .replace(/[\u0001-\u0004]/gu, "")
    .replace(/\\textasciitilde\s*(?:\{\})?/gu, "\u0001")
    .replace(/\\textbackslash\s*(?:\{\})?/gu, "\u0004")
    .replace(/\\textbraceleft\s*(?:\{\})?/gu, "\u0002")
    .replace(/\\textbraceright\s*(?:\{\})?/gu, "\u0003")
    .replace(/\\\{/gu, "\u0002")
    .replace(/\\\}/gu, "\u0003")
    // \"{a}  \'e  \v{c}  \c c
    .replace(/\\([`'^~"=.])\s*\{?\\?([A-Za-z])\}?/gu, (_m, mark: string, letter: string) =>
      letter === "i" && mark !== "." ? "i" + accent(mark) : letter + accent(mark),
    )
    .replace(/\\([uvcH])\s*\{([A-Za-z])\}/gu, (_m, mark: string, letter: string) => {
      return letter + accent(mark);
    })
    .replace(/\\([uvcH])\s+([A-Za-z])/gu, (_m, mark: string, letter: string) => {
      return letter + accent(mark);
    })
    .replace(
      /\\(ss|oe|OE|ae|AE|aa|AA|dj|DJ|o|O|l|L|i)(?![A-Za-z])\s*\{?\}?/gu,
      (_m, name: string) => {
        return LETTERS.get(name) ?? name;
      },
    )
    .replace(/\\([&%$#_])/gu, "$1")
    .replace(/\\textendash|--/gu, LATEX.dash)
    .replace(/~/gu, " ");
  text = text
    .replace(/\\[A-Za-z]+\s*/gu, "")
    .replace(/[{}]/gu, "")
    .replace(/\u0001/gu, "~")
    .replace(/\u0002/gu, "{")
    .replace(/\u0003/gu, "}")
    .replace(/\u0004/gu, "\\");
  return canFit(text) && isBounded(text) ? text.normalize("NFC") : text;
}

/** Plain text of one field: forbidden code points out, white space collapsed, ends trimmed. */
export function cleanText(raw: string): string {
  return raw
    .replace(/[\t\n\r\u0085\u2028\u2029]+/gu, " ")
    .replace(FORBIDDEN, "")
    .replace(/\s+/gu, " ")
    .trim();
}

/** Length in code points, as the source record counts it. */
export const codePoints = (text: string): number => [...text].length;

const DOI_PATTERN = /^10\.[0-9]{4,9}\/[!-~]{1,300}$/u;
/** A DOI in its one spelling (lowercase, no resolver prefix), or null. */
export function normalizeDoi(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const doi = raw
    .trim()
    .replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/iu, "")
    .toLowerCase();
  return DOI_PATTERN.test(doi) && doi.length <= 300 ? doi : null;
}

/** An ISBN-10 or ISBN-13 as its digits with a valid check digit, or null. */
export function normalizeIsbn(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const valid = (text: string): string | null => {
    const isbn = text
      .replace(/^isbn(?:-1[03])?:?\s*/iu, "")
      .replace(/[-\s]/gu, "")
      .toUpperCase();
    if (!/^(?:[0-9]{9}[0-9X]|97[89][0-9]{10})$/u.test(isbn)) return null;
    const digits = [...isbn].map((c) => (c === "X" ? 10 : Number(c)));
    const ok =
      digits.length === 10
        ? digits.reduce((sum, d, i) => sum + d * (10 - i), 0) % 11 === 0
        : digits.reduce((sum, d, i) => sum + d * (i % 2 === 0 ? 1 : 3), 0) % 10 === 0;
    return ok ? isbn : null;
  };
  // Several numbers may share one field ("9780306406157; 0306406152"). One-character delimiters,
  // so a long run of white space costs a linear scan. A number may itself be written with spaces
  // ("978 0 306 40615 7"): a part is tried whole first, then word by word.
  for (const part of raw.slice(0, 2000).split(/[;,]/u)) {
    const whole = valid(part);
    if (whole !== null) return whole;
    for (const word of part.split(/\s/u)) {
      const one = word === "" ? null : valid(word);
      if (one !== null) return one;
    }
  }
  return null;
}

/** A title reduced to what identifies it: letters and digits, lowercase, no accents. */
export function titleKey(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

const MAX = { family: 200, given: 200, name: 300 } as const;

/** One person from "Family, Given" or "Given Family"; an organization when braced or literal. */
export function authorOf(
  raw: string,
  organization = false,
  latex = false,
): SourceAuthorLike | null {
  // LaTeX is the markup of BibTeX only; the text of RIS and CSL JSON is read as it stands.
  const name = cleanText(latex ? unLatex(raw) : raw);
  if (name === "") return null;
  if (organization) return name.length <= MAX.name ? { kind: "organization", name } : null;
  const comma = name.indexOf(",");
  if (comma >= 0) return personOf(name.slice(0, comma), name.slice(comma + 1));
  const words = name.split(" ");
  const family = words.pop() ?? "";
  return personOf(family, words.join(" "));
}

/**
 * One person from its family and given name, each already plain text (no LaTeX), kept whole: a
 * comma in either part stays in it. Null when there is no family name or a part is too long.
 */
export function personOf(familyRaw: string, givenRaw: string): SourceAuthorLike | null {
  const family = cleanText(familyRaw);
  let given = cleanText(givenRaw);
  if (family === "") return null;
  // The record wants a given name; an author known by one name only keeps it in `given` as well.
  if (given === "") given = family;
  if (codePoints(family) > MAX.family || codePoints(given) > MAX.given) return null;
  return { kind: "person", family, given };
}

/** `personOf` with the fact that a name that was there could not be kept. */
export function personResult(
  family: string,
  given: string,
): { author: SourceAuthorLike | null; lost: boolean } {
  if (cleanText(family) === "" && cleanText(given) === "") return { author: null, lost: false };
  const author = personOf(family, given);
  return { author, lost: author === null };
}

/** `author` with the fact that a name that was there could not be kept (so the entry is refused). */
export function authorResult(
  raw: string,
  organization = false,
  latex = false,
): { author: SourceAuthorLike | null; lost: boolean } {
  if (cleanText(latex ? unLatex(raw) : raw) === "") return { author: null, lost: false };
  const author = authorOf(raw, organization, latex);
  return { author, lost: author === null };
}

/** A year from a free date ("2019", "2019-05-02", "May 2019"): four digits from 1000, or undefined. */
export function yearOf(raw: string | undefined): number | undefined {
  const match = raw === undefined ? null : /(?<![0-9])([1-9][0-9]{3})(?![0-9])/u.exec(raw);
  return match === null ? undefined : Number(match[1]);
}

/** A calendar date YYYY-MM-DD from a free date that holds all three parts, or undefined. */
export function isoDateOf(raw: string | undefined): string | undefined {
  const match = raw === undefined ? null : /(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/u.exec(raw);
  if (match === null) return undefined;
  const [y, m, d] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return undefined;
  }
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Pages with a plain hyphen between the numbers: "10--20" and "10–20" become "10-20". */
export function pagesOf(raw: string): string {
  return raw
    .split(/[\u2013\u2014-]+/u)
    .map((part) => part.trim())
    .join("-");
}
