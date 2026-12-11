// CSL JSON (Zotero "CSL JSON", Mendeley and Pandoc): reading and writing. Pure: no I/O.
import { NO_PLACE, NO_PUBLISHER, finish } from "./build.ts";
import { authorOf, cleanText, isoDateOf, pagesOf } from "./text.ts";
import {
  MAX_IMPORT_ENTRIES,
  type EntryRejection,
  type ExportableSource,
  type ImportedEntry,
  type Neutral,
  type ParsedFile,
} from "./types.ts";
import type { SourcePerson } from "../document/index.ts";

type Json = unknown;
const isObject = (value: Json): value is { [key: string]: Json } =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const str = (value: Json): string | undefined => {
  if (typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return undefined;
};

/** "date-parts": [[2019, 5, 2]] to its numbers, or a "raw" / "literal" date as written. */
function datePartsOf(value: Json): number[] | undefined {
  if (!isObject(value)) return undefined;
  const parts = value["date-parts"];
  if (Array.isArray(parts) && Array.isArray(parts[0])) {
    const numbers = (parts[0] as Json[]).map((p) => (typeof p === "string" ? Number(p) : p));
    return numbers.every((p) => typeof p === "number" && Number.isInteger(p))
      ? (numbers as number[])
      : undefined;
  }
  const text = str(value.raw) ?? str(value.literal);
  if (text === undefined) return undefined;
  const match = /(?<![0-9])([1-9][0-9]{3})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?/u.exec(text);
  return match === null
    ? undefined
    : [match[1], match[2], match[3]].filter((p) => p !== undefined).map(Number);
}

const KIND: Readonly<{ [type: string]: Neutral["kind"] }> = {
  book: "book",
  thesis: "book",
  report: "book",
  "article-journal": "article",
  "article-magazine": "article",
  "article-newspaper": "article",
  article: "article",
  chapter: "chapter",
  "paper-conference": "chapter",
  webpage: "web",
  "post-weblog": "web",
  post: "web",
};

function peopleOf(value: Json): Neutral["authors"] {
  if (!Array.isArray(value)) return [];
  const out: Neutral["authors"] = [];
  for (const item of value) {
    if (!isObject(item)) continue;
    const literal = str(item.literal);
    const family = str(item.family);
    const given = str(item.given);
    const author =
      literal !== undefined && family === undefined
        ? authorOf(literal, true)
        : family === undefined
          ? null
          : authorOf(`${cleanText(family)}, ${cleanText(given ?? "")}`);
    if (author !== null) out.push(author);
  }
  return out;
}

function neutralOf(item: { [key: string]: Json }): Neutral {
  const kind = KIND[str(item.type) ?? ""] ?? null;
  const issued = datePartsOf(item.issued);
  const accessed = datePartsOf(item.accessed);
  const dateOf = (parts: number[] | undefined) =>
    parts === undefined || parts.length < 3 ? undefined : parts.join("-");
  const clean = (value: Json) => {
    const text = str(value);
    return text === undefined ? undefined : cleanText(text);
  };
  const page = clean(item.page);
  return {
    kind,
    title: clean(item.title),
    authors: peopleOf(item.author),
    editors: peopleOf(item.editor).filter((p): p is SourcePerson => p.kind === "person"),
    year:
      issued?.[0] !== undefined && issued[0] >= 1000 && issued[0] <= 9999 ? issued[0] : undefined,
    container: clean(item["container-title"]) ?? clean(item["collection-title"]),
    volume: clean(item.volume),
    issue: clean(item.issue),
    pages: page === undefined ? undefined : pagesOf(page),
    publisher: clean(item.publisher),
    place: clean(item["publisher-place"]),
    url: str(item.URL)?.replace(/\s+/gu, ""),
    accessed: isoDateOf(dateOf(accessed)),
    doi: str(item.DOI)?.replace(/\s+/gu, ""),
    isbn: clean(item.ISBN),
  };
}

export function parseCslJson(source: string, today: string): ParsedFile {
  let json: Json;
  try {
    json = JSON.parse(source.replace(/^\uFEFF/u, ""));
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  const list = Array.isArray(json)
    ? json
    : isObject(json) && Array.isArray(json.items)
      ? json.items
      : isObject(json)
        ? [json]
        : null;
  if (list === null) return { ok: false, reason: "unreadable" };
  if (list.length === 0) return { ok: false, reason: "empty" };
  if (list.length > MAX_IMPORT_ENTRIES) return { ok: false, reason: "too_many_entries" };
  const entries: { index: number; entry: ImportedEntry }[] = [];
  const rejected: EntryRejection[] = [];
  (list as Json[]).forEach((item, index) => {
    if (!isObject(item)) {
      rejected.push({ index, reason: "invalid_record" });
      return;
    }
    const built = finish(neutralOf(item), today);
    if (built.ok) entries.push({ index, entry: built.entry });
    else rejected.push({ index, ...built.rejection });
  });
  return { ok: true, entries, rejected };
}

export function toCslJson(sources: readonly ExportableSource[]): string {
  const items = sources.map((source) => {
    const r = source.record;
    const person = (p: { family: string; given: string }) => ({ family: p.family, given: p.given });
    const item: { [key: string]: Json } = {
      id: r.id,
      type:
        r.type === "article"
          ? "article-journal"
          : r.type === "web"
            ? "webpage"
            : r.type === "book"
              ? "book"
              : "chapter",
      title: r.title,
      author: r.authors.map((a) => (a.kind === "person" ? person(a) : { literal: a.name })),
    };
    if (!source.undated) item.issued = { "date-parts": [[r.year]] };
    if (r.type === "article") {
      item["container-title"] = r.journal;
      if (r.volume !== undefined) item.volume = r.volume;
      if (r.issue !== undefined) item.issue = r.issue;
      if (r.pages !== undefined) item.page = r.pages;
    } else if (r.type === "chapter") {
      item.editor = r.editors.map(person);
      item["container-title"] = r.bookTitle;
      if (r.pages !== undefined) item.page = r.pages;
    }
    if (r.type === "book" || r.type === "chapter") {
      if (r.place !== NO_PLACE) item["publisher-place"] = r.place;
      if (r.publisher !== NO_PUBLISHER) item.publisher = r.publisher;
    }
    if (r.type === "web") {
      item.URL = r.url;
      item.accessed = { "date-parts": [r.accessed.split("-").map(Number)] };
    }
    if (source.doi !== null) item.DOI = source.doi;
    if (source.isbn !== null) item.ISBN = source.isbn;
    return item;
  });
  return `${JSON.stringify(items, null, 2)}\n`;
}
