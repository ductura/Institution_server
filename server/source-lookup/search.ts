import { type CallGate, json } from "./catalogue.ts";
import { crossrefMetadata, record, type SourceMetadata } from "./metadata.ts";

export const SOURCE_SEARCH_MIN_LENGTH = 3;
export const SOURCE_SEARCH_MAX_LENGTH = 300;
export const SOURCE_SEARCH_MAX_RESULTS = 10;

export type SourceSearchHit = { source: SourceMetadata; doi?: string };

export type SourceSearchResult =
  | { kind: "found"; hits: SourceSearchHit[] }
  | { kind: "unavailable" | "timeout" }
  | { kind: "limited"; retryAfter: number };

export type SourceSearch = (query: string) => Promise<SourceSearchResult>;

const MIN_INTERVAL_MS = 1000;
const SEARCH_TIMEOUT_MS = 7000;
const FIELDS = [
  "DOI",
  "title",
  "type",
  "author",
  "issued",
  "container-title",
  "publisher",
  "publisher-location",
  "volume",
  "issue",
  "page",
].join(",");
const DOI_SHAPE = /^10\.\d{4,9}\/\S{1,400}$/u;

/** Collapses whitespace and drops control characters; null when the text is too short or long. */
export function parseSourceQuery(raw: string): string | null {
  const query = raw
    .replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return query.length >= SOURCE_SEARCH_MIN_LENGTH && query.length <= SOURCE_SEARCH_MAX_LENGTH
    ? query
    : null;
}

function hit(raw: unknown): SourceSearchHit | undefined {
  const work = record(raw);
  const source = work && crossrefMetadata(work);
  if (!source) return undefined;
  const doi = typeof work.DOI === "string" && DOI_SHAPE.test(work.DOI) ? work.DOI : undefined;
  return { source, ...(doi && { doi }) };
}

/**
 * Free-text search of Crossref (public, no key), through the same fixed HTTPS
 * address, no redirects, one call per second and timeout as the DOI lookup (D-232).
 */
export function createSourceSearch(
  contact: string,
  {
    fetcher = fetch,
    now = () => performance.now(),
    timeoutMs = SEARCH_TIMEOUT_MS,
    crossrefGate = { at: 0 },
  }: {
    fetcher?: typeof fetch;
    now?: () => number;
    timeoutMs?: number;
    crossrefGate?: CallGate;
  } = {},
): SourceSearch {
  return async (query) => {
    const start = now();
    if (start < crossrefGate.at) {
      return { kind: "limited", retryAfter: Math.ceil((crossrefGate.at - start) / 1000) };
    }
    crossrefGate.at = start + MIN_INTERVAL_MS;
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      const params = new URLSearchParams({
        "query.bibliographic": query,
        rows: String(SOURCE_SEARCH_MAX_RESULTS),
        select: FIELDS,
      });
      const response = await fetcher(`https://api.crossref.org/works?${params}`, {
        redirect: "error",
        signal,
        headers: { accept: "application/json", "user-agent": `Ductura (${contact})` },
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        throw new Error("catalogue search failed");
      }
      const items = record(record(await json(response))?.message)?.items;
      if (!Array.isArray(items)) throw new Error("invalid catalogue search");
      signal.throwIfAborted();
      const hits = items.slice(0, SOURCE_SEARCH_MAX_RESULTS).flatMap((item) => hit(item) ?? []);
      return { kind: "found", hits };
    } catch {
      return { kind: signal.aborted ? "timeout" : "unavailable" };
    }
  };
}
