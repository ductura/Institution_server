import { record } from "./metadata.ts";

/**
 * OpenAlex (public, no key) as the second public catalogue for the existence and retraction
 * check of one reference (LIT-PROVJERA-POSTOJANJA-SRV). Its `is_retracted` flag comes from the
 * Retraction Watch data. Only the DOI or the title of the reference is ever put in an address,
 * never the text of a work, the student or the institution (D-232). The items are shaped like
 * Crossref items (`title`, `issued`) so the Crossref scoring can read them unchanged.
 */

export type OpenAlexItem = { item: Record<string, unknown>; retracted: boolean };

const WORKS = "https://api.openalex.org/works";
const SELECT = "display_name,publication_year,is_retracted";

/** Address for one DOI (path segments are encoded one by one, the slash stays). */
export function openAlexDoiUrl(doi: string): string {
  return `${WORKS}/doi:${doi.split("/").map(encodeURIComponent).join("/")}?${new URLSearchParams({ select: SELECT })}`;
}

/** Address for a title search, at most five records. */
export function openAlexTitleUrl(title: string): string {
  return `${WORKS}?${new URLSearchParams({ search: title, "per-page": "5", select: SELECT })}`;
}

function itemOf(raw: unknown): OpenAlexItem | undefined {
  const work = record(raw);
  const title = work?.display_name;
  if (work === undefined || typeof title !== "string" || title === "") return undefined;
  const year = work.publication_year;
  return {
    item: {
      title: [title],
      ...(typeof year === "number" && Number.isInteger(year) && year >= 1000 && year <= 9999
        ? { issued: { "date-parts": [[year]] } }
        : {}),
    },
    retracted: work.is_retracted === true,
  };
}

/** The one work of a DOI answer; throws on an answer that is not a work. */
export function openAlexWork(body: unknown): OpenAlexItem {
  const found = itemOf(body);
  if (found === undefined) throw new Error("invalid catalogue answer");
  return found;
}

/** The works of a search answer, at most five; throws on an answer without a results list. */
export function openAlexResults(body: unknown): OpenAlexItem[] {
  const results = record(body)?.results;
  if (!Array.isArray(results)) throw new Error("invalid catalogue answer");
  return results.slice(0, 5).flatMap((raw) => itemOf(raw) ?? []);
}
