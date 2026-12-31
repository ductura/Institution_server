// RIS (Zotero "RIS", Mendeley "RIS"): reading and writing. Pure: no I/O.
import { noteLines, readAdded } from "./added-read.ts";
import { addedFormOf, ownFields } from "./added-types.ts";
import { NO_PLACE, NO_PUBLISHER } from "./build.ts";
import { authorResult, cleanText, isoDateOf, pagesOf, yearOf } from "./text.ts";
import {
  MAX_IMPORT_ENTRIES,
  type Built,
  type EntryRejection,
  type ExportableSource,
  type Neutral,
  type ReadFile,
} from "./types.ts";
import type { SourcePerson } from "../document/index.ts";
import type { SourceAuthorLike } from "./types.ts";

type RisRecord = { readonly tags: [string, string][] };

const LINE = /^([A-Z][A-Z0-9])  - ?(.*)$/u;

function scan(source: string): RisRecord[] {
  const records: RisRecord[] = [];
  let current: RisRecord | null = null;
  for (const line of source.replace(/^\uFEFF/u, "").split(/\r\n|\r|\n/u)) {
    const match = LINE.exec(line);
    if (match === null) {
      // A continuation of the previous value.
      const last = current?.tags[current.tags.length - 1];
      if (last !== undefined && line.trim() !== "") last[1] += ` ${line.trim()}`;
      continue;
    }
    const [, tag, value] = match as unknown as [string, string, string];
    if (tag === "TY") {
      current = { tags: [] };
      records.push(current);
    }
    if (current === null) continue;
    if (tag === "ER") {
      current = null;
      continue;
    }
    current.tags.push([tag, value.trim()]);
  }
  return records;
}

const KIND = new Map<string, Neutral["kind"]>([
  ["BOOK", "book"],
  ["EBOOK", "book"],
  ["EDBOOK", "book"],
  ["THES", "book"],
  ["RPRT", "book"],
  ["GEN", null],
  ["JOUR", "article"],
  ["MGZN", "article"],
  ["NEWS", "article"],
  ["EJOUR", "article"],
  ["CHAP", "chapter"],
  ["ECHAP", "chapter"],
  ["CONF", "chapter"],
  ["CPAPER", "chapter"],
  ["ELEC", "web"],
  ["WEB", "web"],
  ["BLOG", "web"],
  ["ICOMM", "web"],
]);

function neutralOf(record: RisRecord): Neutral {
  const all = (...tags: string[]) =>
    record.tags.filter(([t]) => tags.includes(t)).map(([, v]) => v);
  const first = (...tags: string[]) => {
    const value = all(...tags)[0];
    return value === undefined ? undefined : cleanText(value);
  };
  const type = record.tags.find(([t]) => t === "TY")?.[1].toUpperCase() ?? "";
  const kind = KIND.get(type) ?? null;
  // RIS writes a person as "Family, Given" and an organization as one name with no comma.
  let lost = false;
  const people: SourceAuthorLike[] = [];
  for (const name of all("AU", "A1")) {
    const bare = name.replace(/,\s*$/u, "");
    const result = authorResult(bare, !/,/u.test(bare));
    lost ||= result.lost;
    if (result.author !== null) people.push(result.author);
  }
  const editors: SourcePerson[] = [];
  for (const name of all("A2", "ED")) {
    const result = authorResult(name);
    // An editor that is an organization (no comma) is no person: refused, not dropped.
    lost ||= result.lost || (result.author !== null && result.author.kind !== "person");
    if (result.author !== null && result.author.kind === "person") editors.push(result.author);
  }
  const translators: SourcePerson[] = [];
  let translatorLost = false;
  for (const name of all("A4")) {
    const { author, lost: gone } = authorResult(name);
    translatorLost ||= gone || (author !== null && author.kind !== "person");
    if (author !== null && author.kind === "person") translators.push(author);
  }
  // In a chapter T2 is the book title; in an article it is the journal.
  const container = kind === "article" ? first("JO", "JF", "JA", "T2") : first("T2", "BT", "J2");
  const date = first("PY", "Y1", "DA");
  const pages = first("SP");
  const end = first("EP");
  const range = pages === undefined ? undefined : end === undefined ? pages : `${pages}-${end}`;
  const serial = first("SN");
  const notes = noteLines(all("N1"));
  const added = readAdded("ris", {
    type,
    named: notes.get("type"),
    text: ({ ris, bibtex }) =>
      (ris === null ? cleanText(notes.get(bibtex) ?? "") : first(ris)) || undefined,
    // The interviewers stand where the editors do and were read, and judged, with them.
    people: () => ({ persons: editors, lost: false }),
    year: () => yearOf(first("PY", "Y1")),
  });
  return {
    kind,
    lost,
    title: first("TI", "T1"),
    authors: people,
    editors,
    year: yearOf(date),
    container,
    volume: first("VL"),
    issue: first("IS"),
    pages: range === undefined ? undefined : pagesOf(range),
    publisher: first("PB"),
    place: first("CY"),
    url: all("UR")[0]?.replace(/\s+/gu, ""),
    accessed: isoDateOf(first("Y2")),
    doi: all("DO")[0]?.replace(/\s+/gu, ""),
    // SN holds an ISBN for a book and an ISSN for a journal; a journal's number is not kept.
    isbn: kind === "article" ? undefined : serial,
    serial,
    // Zotero writes the series of any entry as T3; a book has no other use of T2.
    series: first("T3") ?? (kind === "book" ? first("T2") : undefined),
    edition: first("ET"),
    translators,
    translatorLost,
    added,
  };
}

export function parseRis<Kept>(
  source: string,
  build: (neutral: Neutral) => Built<Kept>,
): ReadFile<Kept> {
  const records = scan(source);
  if (records.length === 0)
    return { ok: false, reason: source.trim() === "" ? "empty" : "unreadable" };
  if (records.length > MAX_IMPORT_ENTRIES) return { ok: false, reason: "too_many_entries" };
  const entries: { index: number; kept: Kept }[] = [];
  const rejected: EntryRejection[] = [];
  records.forEach((record, index) => {
    const built = build(neutralOf(record));
    if (built.ok) entries.push({ index, kept: built.kept });
    else rejected.push({ index, ...built.rejection });
  });
  return { ok: true, entries, rejected };
}

const oneLine = (value: string) => value.replace(/\s+/gu, " ").trim();

export function toRis(sources: readonly ExportableSource[]): string {
  const out: string[] = [];
  for (const source of sources) {
    const r = source.record;
    const lines: [string, string][] = [];
    const form = addedFormOf(r.type);
    lines.push([
      "TY",
      form?.ris ??
        (r.type === "article"
          ? "JOUR"
          : r.type === "web"
            ? "ELEC"
            : r.type === "book"
              ? "BOOK"
              : "CHAP"),
    ]);
    for (const a of r.authors ?? []) {
      lines.push(["AU", a.kind === "person" ? `${a.family}, ${a.given}` : a.name]);
    }
    lines.push(["TI", r.title]);
    if (!source.undated && r.year !== undefined) lines.push(["PY", String(r.year)]);
    if (r.type === "article") {
      if (r.journal !== undefined) lines.push(["JO", r.journal]);
      if (r.volume !== undefined) lines.push(["VL", r.volume]);
      if (r.issue !== undefined) lines.push(["IS", r.issue]);
    } else if (r.type === "chapter") {
      for (const e of r.editors ?? []) lines.push(["A2", `${e.family}, ${e.given}`]);
      if (r.bookTitle !== undefined) lines.push(["T2", r.bookTitle]);
    }
    if (form?.named.includes("ris")) lines.push(["N1", `type: ${r.type}`]);
    for (const { slot, value } of ownFields(r)) {
      if (typeof value !== "string")
        for (const p of value) lines.push([slot.ris ?? "N1", `${p.family}, ${p.given}`]);
      else if (slot.ris === null) lines.push(["N1", `${slot.bibtex}: ${value}`]);
      else lines.push([slot.ris, slot.ris === "DA" ? value.replace(/-/gu, "/") : value]);
    }
    if (r.pages !== undefined) {
      const [start, ...rest] = r.pages.split("-");
      lines.push(["SP", start ?? r.pages]);
      if (rest.length > 0) lines.push(["EP", rest.join("-")]);
    }
    if (r.type === "book" || r.type === "chapter") {
      if (r.place !== undefined && r.place !== NO_PLACE) lines.push(["CY", r.place]);
      if (r.publisher !== undefined && r.publisher !== NO_PUBLISHER)
        lines.push(["PB", r.publisher]);
    }
    if ((r.type === "web" || form !== undefined) && r.url !== undefined) lines.push(["UR", r.url]);
    if (r.edition !== undefined) lines.push(["ET", r.edition]);
    if (r.series !== undefined) lines.push(["T3", r.series]);
    for (const t of r.translator ?? []) lines.push(["A4", `${t.family}, ${t.given}`]);
    if (r.accessed !== undefined) lines.push(["Y2", r.accessed.replace(/-/gu, "/")]);
    if (source.doi !== null) lines.push(["DO", source.doi]);
    if (source.isbn !== null) lines.push(["SN", source.isbn]);
    lines.push(["ER", ""]);
    out.push(lines.map(([tag, value]) => `${tag}  - ${oneLine(value)}`.trimEnd()).join("\n"));
  }
  return out.length === 0 ? "" : `${out.join("\n\n")}\n`;
}
