// BibTeX (Zotero "BibTeX", Mendeley "BibTeX"): reading and writing. Pure: no I/O.
import { readAdded, type AddedEntry } from "./added-read.ts";
import { addedFormOf, ownFields } from "./added-types.ts";
import { NO_PLACE, NO_PUBLISHER } from "./build.ts";
import {
  authorResult,
  cleanText,
  isoDateOf,
  pagesOf,
  personResult,
  unLatex,
  yearOf,
} from "./text.ts";
import {
  MAX_IMPORT_ENTRIES,
  type Built,
  type EntryRejection,
  type ExportableSource,
  type Neutral,
  type ReadFile,
} from "./types.ts";
import type { SourcePerson } from "../document/index.ts";

type RawEntry = { readonly type: string; readonly fields: Map<string, string> };

/** The entries of a BibTeX file, or null when a brace or quote is left open. */
function scan(source: string): RawEntry[] | null {
  const entries: RawEntry[] = [];
  let i = 0;
  const n = source.length;
  while (i < n) {
    const at = source.indexOf("@", i);
    if (at < 0) break;
    i = at + 1;
    const head = /^([A-Za-z]+)\s*([({])/u.exec(source.slice(i, i + 40));
    if (head === null) continue;
    const type = head[1]!.toLowerCase();
    const close = head[2] === "(" ? ")" : "}";
    i += head[0].length;
    if (type === "comment" || type === "preamble" || type === "string") {
      // Only the opening delimiter's own pair nests; the other kind and an
      // escaped delimiter are plain text.
      const open = head[2]!;
      let depth = 1;
      while (i < n && depth > 0) {
        const c = source[i++];
        if (c === "\\") i += 1;
        else if (c === open) depth += 1;
        else if (c === close) depth -= 1;
      }
      if (depth > 0) return null;
      continue;
    }
    // The citation key, up to the first comma.
    const comma = source.indexOf(",", i);
    if (comma < 0) return null;
    i = comma + 1;
    const fields = new Map<string, string>();
    for (;;) {
      while (i < n && /[\s,]/u.test(source[i]!)) i += 1;
      if (i >= n) return null;
      if (source[i] === close || source[i] === "}") {
        i += 1;
        break;
      }
      const name = /^[A-Za-z][A-Za-z0-9_:-]*/u.exec(source.slice(i, i + 60));
      if (name === null) return null;
      i += name[0].length;
      while (i < n && /\s/u.test(source[i]!)) i += 1;
      if (source[i] !== "=") return null;
      i += 1;
      let value = "";
      for (;;) {
        while (i < n && /\s/u.test(source[i]!)) i += 1;
        const c = source[i];
        if (c === "{") {
          let depth = 1;
          const start = ++i;
          while (i < n && depth > 0) {
            if (source[i] === "\\") i += 1;
            else if (source[i] === "{") depth += 1;
            else if (source[i] === "}") depth -= 1;
            i += 1;
          }
          if (depth > 0) return null;
          value += source.slice(start, i - 1);
        } else if (c === '"') {
          const start = ++i;
          let depth = 0;
          while (i < n && !(source[i] === '"' && depth === 0)) {
            if (source[i] === "\\") i += 1;
            else if (source[i] === "{") depth += 1;
            else if (source[i] === "}") depth -= 1;
            i += 1;
          }
          if (i >= n) return null;
          value += source.slice(start, i);
          i += 1;
        } else {
          const bare = /^[A-Za-z0-9_:.+/-]+/u.exec(source.slice(i, i + 80));
          if (bare === null) return null;
          i += bare[0].length;
          // A macro ("jan") is not text; a number is.
          if (/^[0-9]+$/u.test(bare[0])) value += bare[0];
        }
        while (i < n && /\s/u.test(source[i]!)) i += 1;
        if (source[i] === "#") {
          i += 1;
          continue;
        }
        break;
      }
      fields.set(name[0].toLowerCase(), value);
    }
    entries.push({ type, fields });
  }
  return entries;
}

/**
 * The text inside the braces when the brace at the start closes at the very end ("{Udruga
 * Izmi{\v s}ljena}"), else null ("{Smith} {Jones}" is two groups, not one braced name).
 */
function wholeBraced(name: string): string | null {
  if (!name.startsWith("{") || !name.endsWith("}")) return null;
  let depth = 0;
  for (let i = 0; i < name.length; i += 1) {
    // A brace after a backslash is a character of the name, not a group.
    if (name[i] === "\\") i += 1;
    else if (name[i] === "{") depth += 1;
    else if (name[i] === "}") {
      depth -= 1;
      if (depth === 0) return i === name.length - 1 ? name.slice(1, -1) : null;
    }
  }
  return null;
}

/** The pieces of a name split at each separator outside braces; an escaped character is skipped. */
function splitTop(name: string, isSeparator: (c: string) => boolean): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < name.length; i += 1) {
    const c = name[i] ?? "";
    if (c === "\\") i += 1;
    else if (c === "{") depth += 1;
    else if (c === "}") depth -= 1;
    else if (depth === 0 && isSeparator(c)) {
      parts.push(name.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(name.slice(start));
  return parts;
}

/**
 * One person as BibTeX reads a name: commas and braces first, LaTeX after, so a comma or a word
 * inside braces stays in its part ("{Kovač, ml.}, {Ana}" is the family name "Kovač, ml.").
 * "von Last, First" and "von Last, Jr, First" keep everything before the last comma as the family
 * name (the record has no suffix field); "First {Two Words}" keeps a braced last group whole.
 */
function personPart(raw: string): ReturnType<typeof personResult> {
  const pieces = splitTop(raw, (c) => c === ",");
  if (pieces.length > 1) {
    const given = pieces.pop() ?? "";
    return personResult(pieces.map((p) => cleanText(unLatex(p))).join(", "), unLatex(given));
  }
  const words = splitTop(raw, (c) => /\s/u.test(c)).filter((w) => w !== "");
  const last = words.at(-1);
  const before = words.slice(0, -1).join(" ");
  // Not when the group is the argument of an accent command before it ("\v {C}").
  const accentArgument = /\\(?:[A-Za-z]+|[`'^~"=.])$/u.test(before);
  if (words.length > 1 && last !== undefined && wholeBraced(last) !== null && !accentArgument) {
    return personResult(unLatex(last), unLatex(before));
  }
  return authorResult(raw, false, true);
}

/** "A and B and {Organization}" to authors; a name in one group of braces is an organization. */
function names(value: string | undefined): {
  people: Neutral["authors"];
  persons: SourcePerson[];
  lost: boolean;
} {
  const people: Neutral["authors"] = [];
  const persons: SourcePerson[] = [];
  if (value === undefined) return { people, persons, lost: false };
  // Split on the word "and" between white space at brace depth 0, in one pass.
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  const isSpace = (c: string | undefined) => c !== undefined && /\s/u.test(c);
  for (let i = 0; i < value.length; i += 1) {
    const c = value[i];
    if (c === "\\") i += 1;
    else if (c === "{") depth += 1;
    else if (c === "}") depth -= 1;
    else if (
      depth === 0 &&
      isSpace(c) &&
      value.slice(i + 1, i + 4).toLowerCase() === "and" &&
      isSpace(value[i + 4])
    ) {
      parts.push(value.slice(start, i));
      start = i + 5;
      i += 4;
    }
  }
  parts.push(value.slice(start));
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed === "") continue;
    // "and others" is BibTeX for "et al.": no person of that name.
    if (trimmed === "others") continue;
    // One group of braces holds one name whole, a comma in it included: it is an organization.
    const result =
      wholeBraced(trimmed) !== null ? authorResult(trimmed, true, true) : personPart(trimmed);
    // One name that cannot be kept refuses the entry, so the names after it are not read.
    if (result.lost) return { people, persons, lost: true };
    const author = result.author;
    if (author === null) continue;
    people.push(author);
    if (author.kind === "person") persons.push(author);
  }
  return { people, persons, lost: false };
}

// A Map, not an object: a file's type such as "constructor" or "__proto__" must not reach
// an inherited property; it is an unsupported type like any other unknown one.
const KIND: ReadonlyMap<string, Neutral["kind"]> = new Map([
  ["book", "book"],
  ["booklet", "book"],
  ["manual", "book"],
  ["proceedings", "book"],
  ["techreport", "book"],
  ["phdthesis", "book"],
  ["mastersthesis", "book"],
  ["thesis", "book"],
  ["report", "book"],
  ["article", "article"],
  ["incollection", "chapter"],
  ["inbook", "chapter"],
  ["inproceedings", "chapter"],
  ["conference", "chapter"],
  ["online", "web"],
  ["electronic", "web"],
  ["www", "web"],
  ["webpage", "web"],
  ["misc", "web"],
]);

/** Names other programs give the fields the export writes. */
const FIELD_ALSO: ReadonlyMap<string, readonly string[]> = new Map([
  ["address", ["location"]],
  ["institution", ["school", "organization"]],
  ["journal", ["journaltitle"]],
  ["publisher", ["organization"]],
]);

function addedOf(entry: RawEntry): AddedEntry | undefined {
  const raw = (name: string) => entry.fields.get(name);
  const plain = (value: string | undefined) =>
    value === undefined ? undefined : cleanText(unLatex(value)) || undefined;
  return readAdded("bibtex", {
    type: entry.type,
    named: plain(raw("entrysubtype")),
    // An identifier in the form of an address is written raw, as the url is.
    text: ({ field, bibtex }) =>
      field === "eli"
        ? unescapeRaw(raw(bibtex) ?? "").replace(/\s+/gu, "") || undefined
        : [bibtex, ...(FIELD_ALSO.get(bibtex) ?? [])]
            .map((name) => plain(raw(name)))
            .find((value) => value !== undefined),
    people: ({ bibtex }) => {
      const { people, persons, lost } = names(raw(bibtex));
      return { persons, lost: lost || people.length !== persons.length };
    },
    year: () => yearOf(plain(raw("year"))),
  });
}

function neutralOf(entry: RawEntry): Neutral {
  const f = (name: string): string | undefined => {
    const value = entry.fields.get(name);
    return value === undefined ? undefined : cleanText(unLatex(value));
  };
  const raw = (name: string) => entry.fields.get(name);
  const kind = KIND.get(entry.type) ?? null;
  const { people, lost: authorsLost } = names(raw("author"));
  const editorNames = names(raw("editor"));
  const editors = editorNames.persons;
  // An editor that is an organization cannot be kept: the record holds persons only.
  const lost = authorsLost || editorNames.lost || editorNames.people.length !== editors.length;
  const translators = names(raw("translator"));
  const date = f("date") ?? f("year");
  const container =
    kind === "article" ? (f("journal") ?? f("journaltitle")) : (f("booktitle") ?? f("maintitle"));
  const pages = f("pages");
  const organization = f("organization") ?? f("institution");
  return {
    kind,
    lost,
    title: f("title"),
    // A report or thesis written by an organization with no author field: no author, refused.
    authors: people,
    editors,
    year: yearOf(date),
    container,
    volume: f("volume"),
    issue: f("number") ?? f("issue"),
    pages: pages === undefined ? undefined : pagesOf(pages),
    publisher: f("publisher") ?? f("school") ?? organization,
    place: f("address") ?? f("location"),
    url: unescapeRaw(raw("url") ?? "").replace(/\s+/gu, "") || undefined,
    accessed: isoDateOf(f("urldate") ?? f("accessed")),
    doi: unescapeRaw(raw("doi") ?? "").replace(/\s+/gu, "") || undefined,
    isbn: f("isbn"),
    series: f("series"),
    edition: f("edition"),
    translators: translators.persons,
    // An organization is no translator (contract v5 §2.12), so it could not be kept.
    translatorLost: translators.lost || translators.people.length !== translators.persons.length,
    added: addedOf(entry),
  };
}

export function parseBibtex<Kept>(
  source: string,
  build: (neutral: Neutral) => Built<Kept>,
): ReadFile<Kept> {
  const raw = scan(source);
  if (raw === null) return { ok: false, reason: "unreadable" };
  if (raw.length === 0) return { ok: false, reason: "empty" };
  if (raw.length > MAX_IMPORT_ENTRIES) return { ok: false, reason: "too_many_entries" };
  const entries: { index: number; kept: Kept }[] = [];
  const rejected: EntryRejection[] = [];
  raw.forEach((item, index) => {
    const built = build(neutralOf(item));
    if (built.ok) entries.push({ index, kept: built.kept });
    else rejected.push({ index, ...built.rejection });
  });
  return { ok: true, entries, rejected };
}

/** A URL or DOI is written raw, so a brace or backslash in it is escaped with a backslash. */
const escapeRaw = (value: string): string => value.replace(/[\\{}]/gu, "\\$&");
/** The reverse, and the escapes Zotero writes in a DOI or URL (`\_`, `\%`, `\&`, `\#`, `\$`). */
const unescapeRaw = (value: string): string => value.replace(/\\([\\{}_%&#$])/gu, "$1");

/**
 * A brace or backslash would change the meaning of the entry, so each is written as the LaTeX macro
 * for it. A macro, not `\{`: BibTeX and biber count the braces of a value whatever stands before
 * them, so a single `\{` would leave the field open, and the reader of names splits on them too.
 */
const escapeBibtex = (value: string): string =>
  value
    // One pass, so the braces of \textbackslash{} are not written again.
    .replace(/[\\{}]/gu, (c) =>
      c === "\\" ? "\\textbackslash{}" : c === "{" ? "\\textbraceleft{}" : "\\textbraceright{}",
    )
    .replace(/([&%$#_])/gu, "\\$1")
    // Read back as a space and as an en dash unless they are written so that the reader keeps them.
    .replace(/~/gu, "\\textasciitilde{}")
    .replace(/--/gu, "-{}-");

/**
 * "{Family}, {Given}": each part in its own braces, so a comma, the word "and" or white space in a
 * part is read back in that part and the person is the same after export and import.
 */
const personName = (p: SourcePerson) => `{${escapeBibtex(p.family)}}, {${escapeBibtex(p.given)}}`;

/** A citation key that is the same for the same list: family name, year, then a letter on a clash. */
function keyOf(source: ExportableSource, used: Set<string>): string {
  const first = source.record.authors?.[0];
  const family =
    first === undefined ? "source" : first.kind === "person" ? first.family : first.name;
  const ascii = family
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^A-Za-z0-9]+/gu, "");
  const stem = `${ascii === "" ? "source" : ascii}${source.undated ? "" : (source.record.year ?? "")}`;
  let key = stem;
  for (let n = 0; used.has(key); n += 1)
    key = `${stem}${"abcdefghijklmnopqrstuvwxyz"[n % 26]}${n >= 26 ? n : ""}`;
  used.add(key);
  return key;
}

export function toBibtex(sources: readonly ExportableSource[]): string {
  const used = new Set<string>();
  const out: string[] = [];
  for (const source of sources) {
    const r = source.record;
    const fields: [string, string][] = [];
    const pages = () => {
      if (r.pages !== undefined) fields.push(["pages", escapeBibtex(r.pages.replace(/-/gu, "--"))]);
    };
    const form = addedFormOf(r.type);
    const type =
      form?.bibtex ??
      (r.type === "article"
        ? "article"
        : r.type === "web"
          ? "online"
          : r.type === "book"
            ? "book"
            : "incollection");
    if (r.authors !== undefined) fields.push(["author", escapeAuthors(r.authors)]);
    fields.push(["title", `{${escapeBibtex(r.title)}}`]);
    if (!source.undated && r.year !== undefined) fields.push(["year", String(r.year)]);
    if (r.type === "article") {
      if (r.journal !== undefined) fields.push(["journal", escapeBibtex(r.journal)]);
      if (r.volume !== undefined) fields.push(["volume", escapeBibtex(r.volume)]);
      if (r.issue !== undefined) fields.push(["number", escapeBibtex(r.issue)]);
      pages();
    } else if (r.type === "book" || r.type === "chapter") {
      if (r.type === "chapter") {
        if (r.editors !== undefined)
          fields.push(["editor", r.editors.map(personName).join(" and ")]);
        if (r.bookTitle !== undefined) fields.push(["booktitle", escapeBibtex(r.bookTitle)]);
      }
      pages();
      if (r.place !== undefined && r.place !== NO_PLACE)
        fields.push(["address", escapeBibtex(r.place)]);
      if (r.publisher !== undefined && r.publisher !== NO_PUBLISHER)
        fields.push(["publisher", escapeBibtex(r.publisher)]);
    } else {
      if (form?.named.includes("bibtex")) fields.push(["entrysubtype", r.type]);
      for (const { slot, value } of ownFields(r)) {
        const written =
          typeof value !== "string"
            ? value.map(personName).join(" and ")
            : slot.field === "eli"
              ? escapeRaw(value)
              : escapeBibtex(value);
        fields.push([slot.bibtex, written]);
      }
      if (r.url !== undefined) fields.push(["url", escapeRaw(r.url)]);
      pages();
    }
    if (r.edition !== undefined) fields.push(["edition", escapeBibtex(r.edition)]);
    if (r.series !== undefined) fields.push(["series", escapeBibtex(r.series)]);
    if (r.translator !== undefined)
      fields.push(["translator", r.translator.map(personName).join(" and ")]);
    if (r.accessed !== undefined) fields.push(["urldate", r.accessed]);
    if (source.doi !== null) fields.push(["doi", escapeRaw(source.doi)]);
    if (source.isbn !== null) fields.push(["isbn", source.isbn]);
    out.push(
      `@${type}{${keyOf(source, used)},\n${fields.map(([k, v]) => `  ${k} = {${v}}`).join(",\n")}\n}\n`,
    );
  }
  return out.join("\n");
}

function escapeAuthors(authors: Neutral["authors"]): string {
  return authors
    .map((a) => (a.kind === "person" ? personName(a) : `{${escapeBibtex(a.name)}}`))
    .join(" and ");
}
