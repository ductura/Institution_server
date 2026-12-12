// A source that is already in the work: the same DOI, or else the same title.
import { normalizeDoi, titleKey } from "./text.ts";

export type KnownSource = {
  readonly id: string;
  readonly doi: string | null;
  readonly title: string;
};

export type Duplicate = { readonly of: string; readonly by: "doi" | "title" };

/** The sources already in a work, indexed once by DOI and by title, so a lookup costs one map read. */
export function createDuplicateIndex(known: readonly KnownSource[] = []) {
  const byDoi = new Map<string, string>();
  const byTitle = new Map<string, string>();
  const add = (source: KnownSource): void => {
    const doi = normalizeDoi(source.doi ?? undefined);
    if (doi !== null && !byDoi.has(doi)) byDoi.set(doi, source.id);
    const key = titleKey(source.title);
    if (key !== "" && !byTitle.has(key)) byTitle.set(key, source.id);
  };
  known.forEach(add);
  return {
    add,
    /**
     * The first known source with the candidate's DOI (compared in its one spelling); only when
     * the candidate has no DOI match, the first with the same title (letters and digits, case and
     * accents ignored). A title that holds no letter or digit never matches.
     */
    find(candidate: { readonly doi: string | null; readonly title: string }): Duplicate | null {
      const doi = normalizeDoi(candidate.doi ?? undefined);
      const byDoiId = doi === null ? undefined : byDoi.get(doi);
      if (byDoiId !== undefined) return { of: byDoiId, by: "doi" };
      const key = titleKey(candidate.title);
      const byTitleId = key === "" ? undefined : byTitle.get(key);
      return byTitleId === undefined ? null : { of: byTitleId, by: "title" };
    },
  };
}

/** One lookup in a list; a caller with many lookups builds `createDuplicateIndex` once. */
export function findDuplicate(
  candidate: { readonly doi: string | null; readonly title: string },
  known: readonly KnownSource[],
): Duplicate | null {
  return createDuplicateIndex(known).find(candidate);
}
