// SRV-LEKTA-REFERENCA: does a reference of a work exist in a public catalogue? The rules of
// Lekta `src/citations/verify-existence.ts` (found at 0.80, probable at 0.60, Dice over character
// bigrams of the title, +0.05 when the year is within one), without I/O: the catalogue answer
// is the argument. The outcome is "not found", never "fabricated": a miss in a catalogue is not
// proof that a source does not exist (C-6..C-9). It is a fact for a person to read; it blocks
// nothing and grades nothing.

/** What leaves for a catalogue about one reference: bibliographic metadata, never the text of the work. */
export type ReferenceToCheck = {
  readonly title: string;
  /** Family names (or the full name of an organization). */
  readonly authors: readonly string[];
  readonly year?: number;
  /** Place and publisher help only to tell a domestic source from a foreign one. */
  readonly publisher?: string;
  readonly place?: string;
};

/** A catalogue record, as the source lookup returns it (a structural copy). */
export type CatalogueCandidate = {
  readonly title: string;
  readonly authors: readonly { readonly name: string; readonly family?: string }[];
  readonly year?: number;
};

export type ReferenceVerdict = "found" | "probable" | "not_found" | "not_indexed" | "unchecked";

export type ReferenceExistence = {
  readonly verdict: ReferenceVerdict;
  /** 0..1, only when a title was compared. */
  readonly score?: number;
  readonly matchedTitle?: string;
};

export const REFERENCE_FOUND_MIN = 0.8;
export const REFERENCE_PROBABLE_MIN = 0.6;
const YEAR_BONUS = 0.05;
const QUERY_MAX_LENGTH = 300;

// Hints of a domestic source: the major catalogue does not index most Croatian ones, so a miss
// there is "check by hand" and not "not found" (Lekta CRO_HINTS).
const DOMESTIC_HINTS = [
  "zavrsni rad",
  "diplomski rad",
  "disertacija",
  "sveuciliste",
  "veleuciliste",
  "zagreb",
  "rijeka",
  "osijek",
  "split",
  "pula",
  "mostar",
  "vjesnik",
  "glasnik",
  "zbornik",
] as const;

/** Lowercase, no accents, only letters and digits, single spaces. */
export function normalizeReferenceText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/đ/gu, "d")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

/** Dice coefficient over character bigrams, 0..1; equal texts are 1, empty ones 0. */
export function titleSimilarity(a: string, b: string): number {
  const left = normalizeReferenceText(a).replace(/ /gu, "");
  const right = normalizeReferenceText(b).replace(/ /gu, "");
  if (left === "" || right === "") return 0;
  if (left === right) return 1;
  if (left.length < 2 || right.length < 2) return 0;
  const counts = new Map<string, number>();
  for (let i = 0; i < left.length - 1; i++) {
    const gram = left.slice(i, i + 2);
    counts.set(gram, (counts.get(gram) ?? 0) + 1);
  }
  let shared = 0;
  for (let i = 0; i < right.length - 1; i++) {
    const gram = right.slice(i, i + 2);
    const available = counts.get(gram) ?? 0;
    if (available > 0) {
      shared++;
      counts.set(gram, available - 1);
    }
  }
  return (2 * shared) / (left.length - 1 + (right.length - 1));
}

/**
 * The free text sent to a catalogue: title, family names and year, nothing else. Control
 * characters go, spaces collapse, it is cut at 300 characters; null when there is no title.
 */
export function referenceQuery(reference: ReferenceToCheck): string | null {
  if (reference.title.replace(/\s+/gu, "").length < 3) return null;
  const text = [reference.title, ...reference.authors, reference.year?.toString()]
    .filter((part): part is string => typeof part === "string")
    .join(" ")
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return text
    .slice(0, QUERY_MAX_LENGTH)
    .replace(/\p{Cs}$/u, "")
    .trimEnd();
}

export function looksDomestic(reference: ReferenceToCheck): boolean {
  const text = ` ${normalizeReferenceText(
    [reference.title, reference.publisher, reference.place].filter(Boolean).join(" "),
  )} `;
  return DOMESTIC_HINTS.some((hint) => text.includes(` ${hint} `));
}

function scoreCandidate(reference: ReferenceToCheck, candidate: CatalogueCandidate): number {
  const near =
    reference.year !== undefined &&
    candidate.year !== undefined &&
    Math.abs(reference.year - candidate.year) <= 1;
  return Math.min(1, titleSimilarity(reference.title, candidate.title) + (near ? YEAR_BONUS : 0));
}

/** The verdict for a reference without a DOI, from the candidates a catalogue search returned. */
export function verdictFromCandidates(
  reference: ReferenceToCheck,
  candidates: readonly CatalogueCandidate[],
): ReferenceExistence {
  if (referenceQuery(reference) === null) return { verdict: "unchecked" };
  let best: CatalogueCandidate | undefined;
  let score = 0;
  for (const candidate of candidates) {
    const value = scoreCandidate(reference, candidate);
    if (value > score) {
      score = value;
      best = candidate;
    }
  }
  const matched = best === undefined ? {} : { matchedTitle: best.title };
  if (score >= REFERENCE_FOUND_MIN) return { verdict: "found", score, ...matched };
  if (score >= REFERENCE_PROBABLE_MIN) return { verdict: "probable", score, ...matched };
  return { verdict: looksDomestic(reference) ? "not_indexed" : "not_found", score };
}

/** The verdict for a DOI: the catalogue resolved it, or answered that it knows no such DOI. */
export function verdictFromDoi(resolved: boolean): ReferenceExistence {
  return { verdict: resolved ? "found" : "not_found" };
}
