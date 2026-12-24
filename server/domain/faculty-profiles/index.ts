// FAK-3-SRV: which Lekta profile the works of a faculty follow by themselves. See README.md.
import { LEKTA_CATALOG } from "../lekta/index.ts";

import { REVIEWED_ROWS } from "./reviewed.ts";
import { PROFILE_ROWS } from "./rows.ts";

/**
 * The kinds of work of an assignment, each with the kind under which Lekta keeps its guidelines. Lekta
 * has none for an essay or a short paper: they follow those for a seminar paper (D-349), and the
 * answer says so.
 */
const KINDS = [
  ["short_paper", "seminar"],
  ["essay", "seminar"],
  ["seminar_paper", "seminar"],
  ["bachelor_thesis", "final"],
  ["master_thesis", "graduate"],
  ["specialist_thesis", "specialist"],
  ["doctoral_thesis", "doctoral"],
] as const;
export type FacultyWorkType = (typeof KINDS)[number][0];
export const FACULTY_WORK_TYPES: readonly FacultyWorkType[] = KINDS.map(([workType]) => workType);
const KIND_OF: ReadonlyMap<string, string> = new Map(KINDS);

type Profile = {
  readonly id: string;
  readonly unit: string;
  readonly kinds: readonly string[];
  readonly status: string;
};

const PROFILES: readonly Profile[] = PROFILE_ROWS.map((row) => {
  const [id = "", unit = "", kinds = "", status = ""] = row.split(" ");
  return { id, unit, kinds: kinds === "-" ? [] : kinds.split(","), status };
});

const REVIEWED: ReadonlySet<string> = new Set(REVIEWED_ROWS.map((row) => row.split(" ")[0] ?? ""));

/**
 * - `one`: the faculty has these guidelines for all its studies. `confirmed` is false while Lekta has
 *   confirmed only a part of them; `seminarRules` is true when the work is of another kind and
 *   follows the guidelines for a seminar paper.
 * - `choose`: there are guidelines, but which hold depends on the study; nothing here picks one.
 * - `none`: no guidelines the server can serve.
 */
export type FacultyProfile =
  | {
      readonly kind: "one";
      readonly profileId: string;
      readonly confirmed: boolean;
      readonly seminarRules: boolean;
    }
  | { readonly kind: "choose"; readonly profileIds: readonly string[] }
  | { readonly kind: "none" };

/** What the faculty (Lekta's unit id) has for this kind of work. */
export function facultyProfileOf(unitId: string, workType: FacultyWorkType): FacultyProfile {
  const kind = KIND_OF.get(workType) ?? "";
  const all = PROFILES.filter((p) => p.unit === unitId && p.kinds.includes(kind));
  const served = all.filter((p) => Object.hasOwn(LEKTA_CATALOG, p.id));
  const [first] = served;
  if (first === undefined) return { kind: "none" };
  // Counted over every profile, also one without a package: then the served one is not the only one.
  if (all.length > 1 || !REVIEWED.has(first.id) || first.status === "research")
    return { kind: "choose", profileIds: served.map((p) => p.id) };
  return {
    kind: "one",
    profileId: first.id,
    confirmed: first.status === "verified",
    seminarRules: kind === "seminar" && workType !== "seminar_paper",
  };
}
