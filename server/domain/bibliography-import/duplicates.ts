// A source that is already in the work: the same DOI, or else the same title.
import { normalizeDoi, titleKey } from "./text.ts";

export type KnownSource = {
  readonly id: string;
  readonly doi: string | null;
  readonly title: string;
};

export type Duplicate = { readonly of: string; readonly by: "doi" | "title" };

/**
 * The first known source with the candidate's DOI (compared in its one spelling); only when the
 * candidate has no DOI match, the first with the same title (letters and digits, case and accents
 * ignored). A title that holds no letter or digit never matches.
 */
export function findDuplicate(
  candidate: { readonly doi: string | null; readonly title: string },
  known: readonly KnownSource[],
): Duplicate | null {
  const doi = normalizeDoi(candidate.doi ?? undefined);
  if (doi !== null) {
    const same = known.find((source) => normalizeDoi(source.doi ?? undefined) === doi);
    if (same !== undefined) return { of: same.id, by: "doi" };
  }
  const key = titleKey(candidate.title);
  if (key === "") return null;
  const same = known.find((source) => titleKey(source.title) === key);
  return same === undefined ? null : { of: same.id, by: "title" };
}
