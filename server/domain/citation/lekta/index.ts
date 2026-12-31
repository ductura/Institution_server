// FAK-4-SRV: the entry of one source in the list of literature by the citation spec of the faculty
// (Lekta's packages, `server/domain/lekta/paketi/citati`). A spec prints only what it covers: for
// any other source the answer is null and the caller keeps the entry of the style family. The
// packages carry no template for the citation in the text, so this module prints none. Pure.
import type { DocumentSourceV5 } from "../../document/index.ts";
import type { Author, IncompleteSource } from "../index.ts";
import { namesWorkKind, renderSpecTemplate, tidy, withWorkKind } from "./render.ts";

export type LektaAuthorFormat = {
  readonly order: "family-first" | "given-first";
  readonly firstAuthorOnlyInverted?: boolean;
  readonly initials: "dotted-spaced" | "dotted-compact" | "plain-compact" | "none";
  readonly separator: string;
  readonly finalJoiner?: string | null;
  readonly etAlAfter?: number | null;
  readonly etAlKeep?: number;
  readonly etAlJoiner?: string;
  readonly etAlText?: string;
  readonly surnameCase?: "upper" | "lower";
};

/** The part of a citation package this module reads. */
export type LektaCitationPackage = {
  readonly ishod: string;
  readonly autori?: LektaAuthorFormat;
  readonly uTekstu?: { readonly nacin: string };
  readonly numeriranje?: { readonly referenceMarker: string } | null;
  readonly vrsteIzvora?: readonly {
    readonly vrsta: string;
    readonly predlozak: string;
    readonly obaveznaPolja?: readonly string[];
  }[];
};

type Kind = "knjiga" | "poglavlje" | "clanak" | "mrezni" | "zavrsni" | "propis";
// The types only v5 has no template in a spec keep the order of the family.
const KIND_OF: Partial<Record<DocumentSourceV5["type"], Kind>> = {
  book: "knjiga",
  chapter: "poglavlje",
  article: "clanak",
  web: "mrezni",
  thesis: "zavrsni",
  legislation: "propis",
};

type Name = { readonly last: string; readonly first: string };

const nameOf = (author: Author): Name =>
  author.kind === "person"
    ? { last: author.family.trim(), first: author.given.trim() }
    : { last: author.name.trim(), first: "" };

const words = (first: string) => first.split(/\s+/).filter(Boolean);
const dotted = (word: string) =>
  word
    .split("-")
    .filter(Boolean)
    .map((part) => `${part[0]!.toUpperCase()}.`);

function givenName(first: string, style: LektaAuthorFormat["initials"]): string {
  switch (style) {
    case "dotted-spaced":
      return words(first)
        .map((word) => dotted(word).join("-"))
        .join(" ");
    case "dotted-compact":
    case "plain-compact":
      return first
        .split(/[\s-]+/)
        .filter(Boolean)
        .map((part) => part[0]!.toUpperCase() + (style === "dotted-compact" ? "." : ""))
        .join("");
    case "none":
      return first;
  }
}

function oneAuthor(name: Name, format: LektaAuthorFormat, inverted: boolean): string {
  // An institution or a surname alone stands as typed.
  if (!name.first) return name.last;
  const last =
    format.surnameCase === "upper"
      ? name.last.toLocaleUpperCase("hr-HR")
      : format.surnameCase === "lower"
        ? name.last.toLocaleLowerCase("hr-HR")
        : name.last;
  const first = givenName(name.first, format.initials);
  if (!inverted) return `${first} ${last}`;
  return format.initials === "plain-compact" ? `${last} ${first}` : `${last}, ${first}`;
}

export function authorsByFormat(authors: readonly Author[], format: LektaAuthorFormat): string {
  const list = authors.map(nameOf);
  if (list.length === 0) return "";
  const etAl = format.etAlAfter != null && list.length > format.etAlAfter;
  const shown = etAl ? list.slice(0, format.etAlKeep ?? format.etAlAfter!) : list;
  const parts = shown.map((name, index) =>
    oneAuthor(
      name,
      format,
      format.order === "family-first" && (!format.firstAuthorOnlyInverted || index === 0),
    ),
  );
  let out =
    parts.length === 1 || etAl || format.finalJoiner == null
      ? parts.join(format.separator)
      : parts.slice(0, -1).join(format.separator) + format.finalJoiner + parts.at(-1)!;
  if (etAl) out += (format.etAlJoiner ?? format.separator) + (format.etAlText ?? "et al.");
  return out.replace(/\s{2,}/g, " ").trim();
}

/** "2026-07-02" as "2. 7. 2026."; anything else as stored. */
function croatianDate(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return match ? `${+match[3]!}. ${+match[2]!}. ${match[1]!}.` : iso;
}

function doiLink(doi: string): string {
  const bare = doi
    .trim()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "");
  return bare ? `https://doi.org/${bare}` : "";
}

// Editors are named "I. Prezime", as Lekta asks for them to be typed.
const INITIAL_FIRST: LektaAuthorFormat = {
  order: "given-first",
  initials: "dotted-spaced",
  separator: ", ",
};

/** The fields of a spec template, from the source of a work. */
function valuesOf(source: IncompleteSource, authors: string): Record<string, string> {
  const text = (value: string | undefined) => value?.trim() ?? "";
  const container = {
    article: source.journal,
    chapter: source.bookTitle,
    legislation: source.gazette,
    thesis: source.kindWord,
  }[source.type as string];
  const url = text(source.url);
  const doiUrl = doiLink(text(source.doi));
  return {
    authors,
    year: source.year === undefined ? "" : `${source.year}${source.yearSuffix ?? ""}`,
    title: text(source.title),
    container: text(container),
    editor: (source.editors ?? [])
      .map((one) => oneAuthor(nameOf(one), INITIAL_FIRST, false))
      .join(", "),
    place: text(source.place),
    publisher: text(source.publisher),
    volume: text(source.volume),
    issue: text(source.type === "legislation" ? source.gazetteIssue : source.issue),
    pages: text(source.pages),
    url,
    doi: text(source.doi),
    doiUrl,
    link: doiUrl || url,
    accessed: croatianDate(text(source.accessed)),
    institution: text(source.institution),
  };
}

/**
 * The entry of a source as the faculty's spec writes it, or null when the spec does not cover it: a
 * pin on a standard style, a type without a template, a source without authors (the packages do not
 * say what stands in their place) or without a field the spec requires, or a numbered list whose
 * spec has no marker.
 */
export function specEntry(
  spec: LektaCitationPackage,
  source: IncompleteSource,
  number?: number,
): string | null {
  if (spec.ishod !== "custom-spec" || !spec.autori) return null;
  const kind = KIND_OF[source.type];
  const type = spec.vrsteIzvora?.find((one) => one.vrsta === kind);
  if (!type || !source.authors?.length) return null;
  const values = valuesOf(source, authorsByFormat(source.authors, spec.autori));
  if ((type.obaveznaPolja ?? []).some((field) => !values[field])) return null;
  const workKind = source.type === "thesis" ? (source.kindWord ?? "") : "";
  // Without the kind the template would call every thesis what its example was.
  if (source.type === "thesis" && !workKind && namesWorkKind(type.predlozak)) return null;
  const entry = tidy(renderSpecTemplate(withWorkKind(type.predlozak, workKind), values));
  if (number === undefined) return entry;
  const marker = spec.numeriranje?.referenceMarker;
  return marker ? `${marker.replace("{n}", String(number))} ${entry}` : null;
}
