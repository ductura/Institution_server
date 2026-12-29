import { type CallGate, json } from "./catalogue.ts";
import { record } from "./metadata.ts";
import { openAlexDoiUrl, openAlexResults, openAlexTitleUrl, openAlexWork } from "./openalex.ts";
import type { OpenAlexItem } from "./openalex.ts";

/**
 * SRV-CITAT-PROVJERA: does a reference exist in Crossref (verify) and which
 * bibliographic fields does Crossref hold for it (enrich). The answer shapes
 * are those of Lekta's citations/verify-existence.ts (ExistenceResult) and
 * bibliography-enrichment.ts (BibliographyEnrichmentCandidate). Only the DOI
 * and the title, authors, year and container of the reference leave the
 * server, never the text of a work (D-232).
 */

export type CitationReference = {
  doi?: string;
  title?: string;
  authors?: string;
  year?: string;
  container?: string;
};

export type RetractionInfo = {
  kind: "retracted" | "partial" | "concern";
  source: string;
  noticeDoi: string;
  date: string;
};

export type ExistenceResult = {
  verdict: "found" | "weak" | "not-found" | "not-indexed";
  score?: number;
  matchedTitle?: string;
  doiResolved?: boolean;
  retraction?: RetractionInfo;
};

export type EnrichmentCandidate = {
  provider: "crossref";
  score: number;
  fields: CitationReference;
  provenance: { url: string; label: string };
};

type Failure = { kind: "unavailable" | "timeout" } | { kind: "limited"; retryAfter: number };
export type VerifyOutcome = ({ kind: "answer" } & ExistenceResult) | Failure;
export type EnrichOutcome = { kind: "answer"; candidate: EnrichmentCandidate | null } | Failure;

export type CitationCheck = {
  verify: (reference: CitationReference) => Promise<VerifyOutcome>;
  enrich: (reference: CitationReference) => Promise<EnrichOutcome>;
};

const CROSSREF = "https://api.crossref.org/works";
const MIN_INTERVAL_MS = 1000;
const TIMEOUT_MS = 7000;
export const CITATION_CACHE_TTL_MS = 60 * 60 * 1000;
const CACHE_MAX = 512;
const FOUND_MIN = 0.8;
const WEAK_MIN = 0.6;
const SELECT = "title,author,issued,DOI,container-title,updated-by";
const DOI_SHAPE = /^10\.\d{4,9}\/\S{1,300}$/u;
// Same hints as Lekta (CRO_HINTS): Crossref indexes little of the Croatian literature.
const CRO_HINTS = [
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
  "medix",
  "socijalna psihijatrija",
  "mostariensia",
];

/** A bare DOI: no doi.org prefix, no "doi:" and no trailing punctuation. */
export function normalizeDoi(raw: string | undefined): string {
  return (raw ?? "")
    .trim()
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//iu, "")
    .replace(/^doi:\s*/iu, "")
    .replace(/[.,;]+$/u, "");
}

export function isDoi(value: string): boolean {
  return DOI_SHAPE.test(value);
}

const fold = (value: unknown): string =>
  (typeof value === "string" ? value : "")
    .replace(/[\u0111\u0110]/gu, "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

/** Like `fold`, but word boundaries survive as one space ("Now here" differs from "Nowhere"). */
const foldWords = (value: unknown): string =>
  (typeof value === "string" ? value : "")
    .replace(/[\u0111\u0110]/gu, "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

function bigrams(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length - 1; i++) out.push(text.slice(i, i + 2));
  return out;
}

/** Dice coefficient over character bigrams of the folded titles, 0..1. */
export function titleSimilarity(left: string | undefined, right: string | undefined): number {
  const a = fold(left);
  const b = fold(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const counts = new Map<string, number>();
  const first = bigrams(a);
  const second = bigrams(b);
  for (const gram of first) counts.set(gram, (counts.get(gram) ?? 0) + 1);
  let shared = 0;
  for (const gram of second) {
    const left = counts.get(gram) ?? 0;
    if (left > 0) {
      shared++;
      counts.set(gram, left - 1);
    }
  }
  return (2 * shared) / (first.length + second.length);
}

function wordScore(left: string | undefined, right: string | undefined): number {
  const words = (value: string | undefined) =>
    (value ?? "")
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean);
  const a = words(left);
  const b = words(right);
  if (a.length === 0 || b.length === 0) return 0;
  if (a.join(" ") === b.join(" ")) return 1;
  const set = new Set(a);
  return b.filter((word) => set.has(word)).length / Math.max(set.size, b.length);
}

function itemYear(item: Record<string, unknown>): number | null {
  const parts = record(item.issued)?.["date-parts"];
  const year = Array.isArray(parts) && Array.isArray(parts[0]) ? parts[0][0] : undefined;
  return typeof year === "number" ? year : null;
}

function firstText(value: unknown): string | undefined {
  return Array.isArray(value) && typeof value[0] === "string" && value[0] !== ""
    ? value[0]
    : undefined;
}

function scoreCandidate(reference: CitationReference, item: Record<string, unknown>): number {
  const similarity = titleSimilarity(reference.title, firstText(item.title));
  const year = itemYear(item);
  const wanted = Number.parseInt(reference.year ?? "", 10);
  const close = year !== null && Number.isFinite(wanted) && Math.abs(year - wanted) <= 1;
  return Math.min(1, similarity + (close ? 0.05 : 0));
}

const RETRACTED = new Set(["retraction", "withdrawal", "removal"]);

// A notice date is a calendar value. Preserve the local day of an offset timestamp and never
// supply a month or day missing from Crossref. An invalid date does not invalidate the notice.
function calendarDate(parts: unknown): string {
  if (!Array.isArray(parts) || !parts.length || parts.length > 3) return "";
  const numbers: unknown[] = Array.from(parts);
  if (!numbers.every((n): n is number => typeof n === "number" && Number.isInteger(n) && n > 0))
    return "";
  const [year, month, day] = numbers;
  if (!year || year > 9999 || (month !== undefined && month > 12)) return "";
  if (day !== undefined && month !== undefined) {
    const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    const limit = month === 2 ? (leap ? 29 : 28) : [4, 6, 9, 11].includes(month) ? 30 : 31;
    if (day > limit) return "";
  }
  return numbers.map((n, i) => String(n).padStart(i ? 2 : 4, "0")).join("-");
}

const CLOCK =
  /^T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:(?:0\d|1[0-3]):[0-5]\d|14:00))$/;

function noticeDate(updated: unknown): string {
  const values = record(updated);
  const stamp = values?.["date-time"];
  const parts = values?.["date-parts"];
  const date = Array.isArray(parts) && parts.length === 1 ? calendarDate(parts[0]) : "";
  if (typeof stamp !== "string") return date;
  const prefix = stamp.slice(0, 10);
  if (!/^\d{4}(?:-\d{2}(?:-\d{2})?)?$/.test(prefix)) return date;
  if (stamp.length > 10 && !CLOCK.test(stamp.slice(10))) return date;
  const local = calendarDate(prefix.split("-").map(Number));
  if (local.startsWith(date)) return local;
  return date.startsWith(local) ? date : "";
}

/** Retraction or expression of concern from Crossref `updated-by`; never from `update-to`. */
export function retractionFromWork(message: unknown): RetractionInfo | null {
  const updatedBy = record(message)?.["updated-by"];
  if (!Array.isArray(updatedBy)) return null;
  let partial: RetractionInfo | null = null;
  let concern: RetractionInfo | null = null;
  for (const entry of updatedBy) {
    const update = record(entry);
    const type = typeof update?.type === "string" ? update.type.toLowerCase() : "";
    const kind = RETRACTED.has(type)
      ? "retracted"
      : type === "partial_retraction"
        ? "partial"
        : type === "expression_of_concern"
          ? "concern"
          : null;
    if (update === undefined || kind === null) continue;
    const info: RetractionInfo = {
      kind,
      source: typeof update.source === "string" ? update.source.slice(0, 100) : "",
      noticeDoi: typeof update.DOI === "string" ? update.DOI.slice(0, 300) : "",
      date: noticeDate(update.updated),
    };
    if (kind === "retracted") return info;
    if (kind === "partial") partial ??= info;
    else concern ??= info;
  }
  return partial ?? concern;
}

/** OpenAlex marks a retracted work (Retraction Watch data) but names no notice. */
const OPENALEX_RETRACTION: RetractionInfo = {
  kind: "retracted",
  source: "openalex",
  noticeDoi: "",
  date: "",
};

function looksCroatian(reference: CitationReference): boolean {
  const text = [reference.title, reference.container]
    .filter(Boolean)
    .join(" ")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
  return CRO_HINTS.some((hint) => text.includes(hint));
}

/** Best Crossref candidate to a verdict; a warning (retraction) only needs the found verdict. */
export function verdictFromCandidates(
  reference: CitationReference,
  items: Record<string, unknown>[],
): ExistenceResult {
  if (!reference.title) return { verdict: "not-found", score: 0 };
  let best: Record<string, unknown> | undefined;
  let bestScore = 0;
  for (const item of items) {
    const score = scoreCandidate(reference, item);
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  const matchedTitle = best && firstText(best.title);
  const score = Math.round(bestScore * 1000) / 1000;
  const shown = matchedTitle === undefined ? {} : { matchedTitle: matchedTitle.slice(0, 1000) };
  if (bestScore >= FOUND_MIN) return { verdict: "found", score, ...shown };
  if (bestScore >= WEAK_MIN) return { verdict: "weak", score, ...shown };
  return { verdict: "not-found", score, ...shown };
}

function fieldsOf(message: Record<string, unknown>): CitationReference {
  const authors = Array.isArray(message.author)
    ? message.author
        .flatMap((raw) => {
          const author = record(raw);
          const family = typeof author?.family === "string" ? author.family.trim() : "";
          const given = typeof author?.given === "string" ? author.given.trim() : "";
          const name = typeof author?.name === "string" ? author.name.trim() : "";
          // A group author has only `name`, a person has `family` (Crossref).
          if (family) return [given ? `${family}, ${given}` : family];
          return name ? [name] : [];
        })
        .slice(0, 50)
        .join("; ")
    : "";
  const year = itemYear(message);
  const doi = typeof message.DOI === "string" ? normalizeDoi(message.DOI) : "";
  const put = <K extends keyof CitationReference>(
    key: K,
    value: string | undefined,
    max: number,
  ) => (value === undefined || value === "" ? {} : { [key]: value.slice(0, max) });
  return {
    ...put("authors", authors, 4000),
    ...put("title", firstText(message.title), 1000),
    ...put("year", year === null ? undefined : String(year), 4),
    ...put("container", firstText(message["container-title"]), 500),
    ...(isDoi(doi) ? { doi } : {}),
  };
}

function candidateOf(
  reference: CitationReference,
  message: Record<string, unknown>,
): EnrichmentCandidate | null {
  const fields = fieldsOf(message);
  if (fields.title === undefined && fields.doi === undefined) return null;
  const wanted = normalizeDoi(reference.doi).toLowerCase();
  const exact = wanted !== "" && fields.doi?.toLowerCase() === wanted;
  return {
    provider: "crossref",
    score: exact ? 1 : Math.round(wordScore(reference.title, fields.title) * 1000) / 1000,
    fields,
    provenance: {
      url: fields.doi
        ? `https://doi.org/${fields.doi}`
        : `${CROSSREF}?${new URLSearchParams({ "query.bibliographic": reference.title ?? "" })}`,
      label: "Crossref",
    },
  };
}

type Entry<T> = { expiresAt: number; value: T };

function remember<T>(cache: Map<string, Entry<T>>, key: string, value: T, at: number) {
  const oldest = cache.keys().next();
  if (cache.size >= CACHE_MAX && !oldest.done) cache.delete(oldest.value);
  cache.set(key, { expiresAt: at + CITATION_CACHE_TTL_MS, value });
}

function recall<T>(cache: Map<string, Entry<T>>, key: string, at: number): T | undefined {
  const hit = cache.get(key);
  if (hit && at < hit.expiresAt) return hit.value;
  cache.delete(key);
  return undefined;
}

const cacheKey = (reference: CitationReference) =>
  JSON.stringify([
    normalizeDoi(reference.doi).toLowerCase(),
    foldWords(reference.title),
    foldWords(reference.authors),
    foldWords(reference.year),
    foldWords(reference.container),
  ]);

type Fetched = { status: "ok"; body: unknown } | { status: "missing" };

/**
 * Crossref (public, no key) through the fixed HTTPS address, no redirects, the
 * shared one call a second per process, a timeout and a bounded answer; the
 * answers (also "not found") are kept for an hour in the memory of the process.
 */
export function createCitationCheck(
  contact: string,
  {
    fetcher = fetch,
    now = () => performance.now(),
    timeoutMs = TIMEOUT_MS,
    crossrefGate = { at: 0 },
    openAlexGate = { at: 0 },
  }: {
    fetcher?: typeof fetch;
    now?: () => number;
    timeoutMs?: number;
    crossrefGate?: CallGate;
    openAlexGate?: CallGate;
  } = {},
): CitationCheck {
  const verified = new Map<string, Entry<ExistenceResult>>();
  const enriched = new Map<string, Entry<EnrichmentCandidate | null>>();

  async function call<T>(
    work: (signal: AbortSignal) => Promise<T>,
    gate: CallGate = crossrefGate,
  ): Promise<{ kind: "answer"; value: T } | Failure> {
    const start = now();
    if (start < gate.at) {
      return { kind: "limited", retryAfter: Math.ceil((gate.at - start) / 1000) };
    }
    gate.at = start + MIN_INTERVAL_MS;
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const value = await work(signal);
      signal.throwIfAborted();
      return { kind: "answer", value };
    } catch {
      return { kind: signal.aborted ? "timeout" : "unavailable" };
    }
  }

  async function get(url: string, signal: AbortSignal, notFound: boolean): Promise<Fetched> {
    const response = await fetcher(url, {
      redirect: "error",
      signal,
      headers: { accept: "application/json", "user-agent": `Ductura (${contact})` },
    });
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      if (notFound && response.status === 404) return { status: "missing" };
      throw new Error("catalogue request failed");
    }
    return { status: "ok", body: await json(response) };
  }

  const worksUrl = (doi: string) => `${CROSSREF}/${encodeURIComponent(doi)}`;
  const queryUrl = (reference: CitationReference) => {
    const text = [reference.title, reference.authors, reference.year, reference.container]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/gu, " ")
      .trim();
    return `${CROSSREF}?${new URLSearchParams({ "query.bibliographic": text, rows: "5", select: SELECT })}`;
  };
  const itemsOf = (body: unknown) => {
    const items = record(record(body)?.message)?.items;
    if (!Array.isArray(items)) throw new Error("invalid catalogue answer");
    return items.slice(0, 5).flatMap((item): Record<string, unknown>[] => {
      const entry = record(item);
      return entry ? [entry] : [];
    });
  };

  /**
   * The second catalogue: OpenAlex by DOI, else by title. What it adds to a Crossref answer is
   * a found where Crossref has no record and a retraction flag Crossref has no notice for; it
   * never lowers a verdict. Null when it could not answer (the Crossref answer then stands, and
   * is not kept, so the next call asks again).
   */
  async function openAlex(
    reference: CitationReference,
    doi: string,
  ): Promise<{ found: ExistenceResult | null; retracted: boolean } | null> {
    const outcome = await call(async (signal): Promise<OpenAlexItem[]> => {
      if (doi !== "") {
        const fetched = await get(openAlexDoiUrl(doi), signal, true);
        return fetched.status === "missing" ? [] : [openAlexWork(fetched.body)];
      }
      const fetched = await get(openAlexTitleUrl(reference.title ?? ""), signal, false);
      return openAlexResults(fetched.status === "ok" ? fetched.body : null);
    }, openAlexGate);
    if (outcome.kind !== "answer") return null;
    const items = outcome.value;
    if (doi !== "") {
      const only = items[0];
      if (only === undefined) return { found: null, retracted: false };
      return {
        found: {
          verdict: "found",
          doiResolved: true,
          matchedTitle: firstText(only.item.title)?.slice(0, 1000) ?? "",
        },
        retracted: only.retracted,
      };
    }
    const verdict = verdictFromCandidates(
      reference,
      items.map((entry) => entry.item),
    );
    if (verdict.verdict !== "found") return { found: null, retracted: false };
    const best = items.find((entry) => firstText(entry.item.title) === verdict.matchedTitle);
    return { found: verdict, retracted: best?.retracted === true };
  }

  /** Crossref's answer, completed from OpenAlex; `complete` is false when OpenAlex did not answer. */
  async function withOpenAlex(
    reference: CitationReference,
    doi: string,
    result: ExistenceResult,
  ): Promise<{ result: ExistenceResult; complete: boolean }> {
    if (result.retraction?.kind === "retracted") return { result, complete: true };
    const extra = await openAlex(reference, doi);
    if (extra === null) return { result, complete: false };
    let merged = result;
    if (result.verdict !== "found" && extra.found !== null) {
      merged = { ...extra.found, ...(result.score !== undefined && { score: result.score }) };
    }
    if (merged.verdict === "found" && extra.retracted) {
      merged = { ...merged, retraction: OPENALEX_RETRACTION };
    }
    return { result: merged, complete: true };
  }

  return {
    async verify(reference) {
      const key = cacheKey(reference);
      const cached = recall(verified, key, now());
      if (cached) return { kind: "answer", ...cached };
      const doi = normalizeDoi(reference.doi);
      const outcome = await call(async (signal): Promise<ExistenceResult> => {
        if (doi !== "") {
          const fetched = await get(worksUrl(doi), signal, true);
          if (fetched.status === "missing") return { verdict: "not-found", doiResolved: false };
          const message = record(record(fetched.body)?.message);
          if (message === undefined) throw new Error("invalid catalogue answer");
          const same =
            typeof message.DOI === "string" &&
            normalizeDoi(message.DOI).toLowerCase() === doi.toLowerCase();
          const retraction = same ? retractionFromWork(message) : null;
          return { verdict: "found", doiResolved: true, ...(retraction && { retraction }) };
        }
        const fetched = await get(queryUrl(reference), signal, false);
        const items = itemsOf(fetched.status === "ok" ? fetched.body : null);
        const result = verdictFromCandidates(reference, items);
        if (result.verdict === "found") {
          const best = items.find((item) => firstText(item.title) === result.matchedTitle);
          const retraction = best === undefined ? null : retractionFromWork(best);
          return retraction ? { ...result, retraction } : result;
        }
        return result.verdict === "not-found" && looksCroatian(reference)
          ? { verdict: "not-indexed", ...(result.score !== undefined && { score: result.score }) }
          : result;
      });
      if (outcome.kind !== "answer") return outcome;
      const second = await withOpenAlex(reference, doi, outcome.value);
      if (second.complete) remember(verified, key, second.result, now());
      return { kind: "answer", ...second.result };
    },

    async enrich(reference) {
      const key = cacheKey(reference);
      const cached = recall(enriched, key, now());
      if (cached !== undefined) return { kind: "answer", candidate: cached };
      const doi = normalizeDoi(reference.doi);
      const outcome = await call(async (signal): Promise<EnrichmentCandidate | null> => {
        if (doi !== "") {
          const fetched = await get(worksUrl(doi), signal, true);
          if (fetched.status === "missing") return null;
          const message = record(record(fetched.body)?.message);
          if (message === undefined) throw new Error("invalid catalogue answer");
          return candidateOf(reference, message);
        }
        const fetched = await get(queryUrl(reference), signal, false);
        const candidates = itemsOf(fetched.status === "ok" ? fetched.body : null).flatMap(
          (item) => candidateOf(reference, item) ?? [],
        );
        return candidates.sort((a, b) => b.score - a.score)[0] ?? null;
      });
      if (outcome.kind !== "answer") return outcome;
      remember(enriched, key, outcome.value, now());
      return { kind: "answer", candidate: outcome.value };
    },
  };
}
