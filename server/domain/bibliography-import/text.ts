// Small text helpers shared by the parsers and the writers. Pure: no I/O.
import { FORBIDDEN_CODE_POINT_RANGES } from "../document/index.ts";
import { LATEX } from "./latex.ts";
import type { SourceAuthorLike } from "./types.ts";

const FORBIDDEN = new RegExp(
  `[${FORBIDDEN_CODE_POINT_RANGES.map(
    ([a, b]) => `\\u{${a.toString(16)}}-\\u{${b.toString(16)}}`,
  ).join("")}]`,
  "gu",
);

// The marks and letters are code points in latex.ts, not text in code (local/no-hardcoded-text).
const ACCENTS: ReadonlyMap<string, string> = LATEX.accents;
const LETTERS: ReadonlyMap<string, string> = LATEX.letters;

// Every mark the patterns below match is in the table; an unknown one adds nothing.
const accent = (mark: string): string => ACCENTS.get(mark) ?? "";

/** LaTeX to plain text: accents, special letters, escaped symbols and braces. */
export function unLatex(raw: string): string {
  let text = raw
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
    .replace(/\\([&%$#_{}])/gu, "$1")
    .replace(/\\textendash|--/gu, LATEX.dash)
    .replace(/~/gu, " ");
  text = text.replace(/\\[A-Za-z]+\s*/gu, "").replace(/[{}]/gu, "");
  return text.normalize("NFC");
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
  // Several numbers may share one field ("9780306406157; 0306406152"): take the first valid one.
  // One-character delimiters, so a long run of white space costs a linear scan, not a backtrack.
  for (const part of raw.slice(0, 2000).split(/[;,\s]/u)) {
    if (part === "") continue;
    const isbn = part
      .replace(/^isbn(?:-1[03])?:?\s*/iu, "")
      .replace(/[-\s]/gu, "")
      .toUpperCase();
    if (!/^(?:[0-9]{9}[0-9X]|97[89][0-9]{10})$/u.test(isbn)) continue;
    const digits = [...isbn].map((c) => (c === "X" ? 10 : Number(c)));
    const ok =
      digits.length === 10
        ? digits.reduce((sum, d, i) => sum + d * (10 - i), 0) % 11 === 0
        : digits.reduce((sum, d, i) => sum + d * (i % 2 === 0 ? 1 : 3), 0) % 10 === 0;
    if (ok) return isbn;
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
  let family: string;
  let given: string;
  if (comma >= 0) {
    family = name.slice(0, comma).trim();
    given = name.slice(comma + 1).trim();
  } else {
    const words = name.split(" ");
    family = words.pop() ?? "";
    given = words.join(" ");
  }
  if (family === "") return null;
  // The record wants a given name; an author known by one name only keeps it in `given` as well.
  if (given === "") given = family;
  if (codePoints(family) > MAX.family || codePoints(given) > MAX.given) return null;
  return { kind: "person", family, given };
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
