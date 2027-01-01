import { type CitationReference, isDoi, normalizeDoi } from "./citation-check.ts";

const TITLE_MAX = 1000;
const AUTHORS_MAX = 1000;
const CONTAINER_MAX = 500;

function clean(value: unknown): string {
  return typeof value === "string"
    ? value
        .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ")
        .replace(/\s+/gu, " ")
        .trim()
    : "";
}

/** "Family, Given", the family name alone, or the name of an organization. */
function nameOf(author: unknown): string {
  if (author === null || typeof author !== "object") return "";
  const { kind, name, family, given } = author as Record<string, unknown>;
  if (kind === "organization") return clean(name);
  return [clean(family), clean(given)].filter((part) => part !== "").join(", ");
}

/** The authors joined by "; ", whole names only, up to the bound. */
function authorsOf(authors: unknown): string {
  let joined = "";
  for (const name of (Array.isArray(authors) ? authors : []).map(nameOf)) {
    if (name === "") continue;
    const next = joined === "" ? name : `${joined}; ${name}`;
    if (next.length > AUTHORS_MAX) break;
    joined = next;
  }
  return joined;
}

/**
 * R-8: the reference a check asks about, from the stored record of a source and
 * its DOI, or null when nothing can be asked: a web source without a DOI is in no
 * catalogue, and without a DOI a title is needed. Only the DOI, title, authors,
 * year and journal or book leave the server; the publisher, place, address and
 * ISBN never do.
 */
export function storedSourceReference(
  record: Readonly<Record<string, unknown>>,
  storedDoi: string | null,
): CitationReference | null {
  const doi = normalizeDoi(storedDoi ?? undefined);
  const known = isDoi(doi);
  const title = clean(record.title).slice(0, TITLE_MAX);
  if (!known && (title === "" || record.type === "web")) return null;
  const authors = authorsOf(record.authors);
  const { year } = record;
  const book = record.type === "chapter" ? record.bookTitle : undefined;
  const container = clean(record.type === "article" ? record.journal : book).slice(
    0,
    CONTAINER_MAX,
  );
  return {
    ...(known && { doi }),
    ...(title !== "" && { title }),
    ...(authors !== "" && { authors }),
    ...(Number.isInteger(year) &&
      (year as number) >= 1000 &&
      (year as number) <= 9999 && { year: String(year) }),
    ...(container !== "" && { container }),
  };
}
