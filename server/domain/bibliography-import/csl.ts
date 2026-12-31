// CSL JSON (Zotero "CSL JSON", Mendeley and Pandoc): reading and writing. Pure: no I/O.
import { noteLines, readAdded } from "./added-read.ts";
import { addedFormOf, ownFields } from "./added-types.ts";
import { NO_PLACE, NO_PUBLISHER } from "./build.ts";
import { authorResult, cleanText, isoDateOf, pagesOf, personResult, yearOf } from "./text.ts";
import {
  MAX_IMPORT_ENTRIES,
  type Built,
  type EntryRejection,
  type ExportableSource,
  type Neutral,
  type ReadFile,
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

// A Map, not an object: a file's type such as "constructor" or "__proto__" must not reach
// an inherited property; it is an unsupported type like any other unknown one.
const KIND: ReadonlyMap<string, Neutral["kind"]> = new Map([
  ["book", "book"],
  ["thesis", "book"],
  ["report", "book"],
  ["article-journal", "article"],
  ["article-magazine", "article"],
  ["article-newspaper", "article"],
  ["article", "article"],
  ["chapter", "chapter"],
  ["paper-conference", "chapter"],
  ["webpage", "web"],
  ["post-weblog", "web"],
  ["post", "web"],
]);

function peopleOf(value: Json): { out: Neutral["authors"]; lost: boolean } {
  const out: Neutral["authors"] = [];
  let lost = false;
  if (!Array.isArray(value)) return { out, lost };
  for (const item of value) {
    if (!isObject(item)) {
      lost = true;
      continue;
    }
    const literal = str(item.literal);
    // Particles and suffix are part of the name: fold them into the stored fields instead of dropping them.
    const particle = str(item["non-dropping-particle"]);
    const base = str(item.family);
    const family =
      base === undefined || particle === undefined
        ? base
        : `${cleanText(particle)} ${cleanText(base)}`;
    const dropping = str(item["dropping-particle"]);
    const suffix = str(item.suffix);
    const given = [str(item.given), dropping, suffix]
      .filter((part): part is string => part !== undefined)
      .map(cleanText)
      .join(" ");
    const result =
      literal !== undefined && family === undefined
        ? authorResult(literal, true)
        : family === undefined
          ? { author: null, lost: true }
          : // Family and given are separate fields: a comma in either stays in it.
            personResult(family, given);
    lost ||= result.lost;
    if (result.author !== null) out.push(result.author);
  }
  return { out, lost };
}

function neutralOf(item: { [key: string]: Json }): Neutral {
  const kind = KIND.get(str(item.type) ?? "") ?? null;
  const issued = datePartsOf(item.issued);
  const accessed = datePartsOf(item.accessed);
  const dateOf = (parts: number[] | undefined) =>
    parts === undefined || parts.length < 3 ? undefined : parts.join("-");
  const clean = (value: Json) => {
    const text = str(value);
    return text === undefined ? undefined : cleanText(text);
  };
  const page = clean(item.page);
  const authors = peopleOf(item.author);
  const editorList = peopleOf(item.editor);
  const translatorList = peopleOf(item.translator);
  const isPerson = (p: Neutral["authors"][number]): p is SourcePerson => p.kind === "person";
  const notes = noteLines((str(item.note) ?? "").split("\n"));
  const added = readAdded("csl", {
    type: str(item.type) ?? "",
    named: notes.get("type"),
    text: ({ csl, bibtex }) =>
      csl === "issued"
        ? dateOf(issued)
        : clean(csl === null ? notes.get(bibtex) : item[csl]) || undefined,
    people: ({ csl }) => {
      const { out, lost } = peopleOf(item[csl ?? ""]);
      return { persons: out.filter(isPerson), lost: lost || !out.every(isPerson) };
    },
    year: () => yearOf(notes.get("year")),
  });
  return {
    kind,
    title: clean(item.title),
    lost: authors.lost || editorList.lost || !editorList.out.every(isPerson),
    authors: authors.out,
    editors: editorList.out.filter(isPerson),
    year:
      issued?.[0] !== undefined && issued[0] >= 1000 && issued[0] <= 9999 ? issued[0] : undefined,
    container: clean(item["container-title"]),
    volume: clean(item.volume),
    issue: clean(item.issue),
    pages: page === undefined ? undefined : pagesOf(page),
    publisher: clean(item.publisher),
    place: clean(item["publisher-place"]),
    url: str(item.URL)?.replace(/\s+/gu, ""),
    accessed: isoDateOf(dateOf(accessed)),
    doi: str(item.DOI)?.replace(/\s+/gu, ""),
    isbn: clean(item.ISBN),
    series: clean(item["collection-title"]),
    seriesIsContainer: true,
    edition: clean(item.edition),
    translators: translatorList.out.filter(isPerson),
    translatorLost: translatorList.lost || !translatorList.out.every(isPerson),
    added,
  };
}

export function parseCslJson<Kept>(
  source: string,
  build: (neutral: Neutral) => Built<Kept>,
): ReadFile<Kept> {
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
  const entries: { index: number; kept: Kept }[] = [];
  const rejected: EntryRejection[] = [];
  (list as Json[]).forEach((item, index) => {
    if (!isObject(item)) {
      rejected.push({ index, reason: "invalid_record" });
      return;
    }
    const built = build(neutralOf(item));
    if (built.ok) entries.push({ index, kept: built.kept });
    else rejected.push({ index, ...built.rejection });
  });
  return { ok: true, entries, rejected };
}

export function toCslJson(sources: readonly ExportableSource[]): string {
  const items = sources.map((source) => {
    const r = source.record;
    const person = (p: { family: string; given: string }) => ({ family: p.family, given: p.given });
    const dateParts = (iso: string) => ({ "date-parts": [iso.split("-").map(Number)] });
    const form = addedFormOf(r.type);
    const item: { [key: string]: Json } = {
      id: r.id,
      type:
        form?.csl ??
        (r.type === "article"
          ? "article-journal"
          : r.type === "web"
            ? "webpage"
            : r.type === "book"
              ? "book"
              : "chapter"),
      title: r.title,
    };
    if (r.authors !== undefined)
      item.author = r.authors.map((a) => (a.kind === "person" ? person(a) : { literal: a.name }));
    if (!source.undated && r.year !== undefined) item.issued = { "date-parts": [[r.year]] };
    if (r.type === "article") {
      if (r.journal !== undefined) item["container-title"] = r.journal;
      if (r.volume !== undefined) item.volume = r.volume;
      if (r.issue !== undefined) item.issue = r.issue;
    } else if (r.type === "chapter") {
      if (r.editors !== undefined) item.editor = r.editors.map(person);
      if (r.bookTitle !== undefined) item["container-title"] = r.bookTitle;
    }
    // What CSL has no variable for, one "name: value" a line, as Zotero keeps it in Extra.
    const notes: string[] = form?.named.includes("csl") ? [`type: ${r.type}`] : [];
    for (const { slot, value } of ownFields(r)) {
      if (typeof value !== "string") item[slot.csl ?? "note"] = value.map(person);
      else if (slot.csl === null) notes.push(`${slot.bibtex}: ${value}`);
      else if (slot.csl === "issued") {
        // One variable for both: the full date stays there, the year of the source is noted.
        if (item.issued !== undefined) notes.push(`year: ${r.year}`);
        item.issued = dateParts(value);
      } else item[slot.csl] = value;
    }
    if (notes.length > 0) item.note = notes.join("\n");
    if (r.pages !== undefined) item.page = r.pages;
    if (r.type === "book" || r.type === "chapter") {
      if (r.place !== undefined && r.place !== NO_PLACE) item["publisher-place"] = r.place;
      if (r.publisher !== undefined && r.publisher !== NO_PUBLISHER) item.publisher = r.publisher;
    }
    if ((r.type === "web" || form !== undefined) && r.url !== undefined) item.URL = r.url;
    if (r.edition !== undefined) item.edition = r.edition;
    if (r.series !== undefined) item["collection-title"] = r.series;
    if (r.translator !== undefined) item.translator = r.translator.map(person);
    if (r.accessed !== undefined) item.accessed = dateParts(r.accessed);
    if (source.doi !== null) item.DOI = source.doi;
    if (source.isbn !== null) item.ISBN = source.isbn;
    return item;
  });
  return `${JSON.stringify(items, null, 2)}\n`;
}
