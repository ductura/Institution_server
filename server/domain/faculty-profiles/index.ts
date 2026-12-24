// FAK-3-SRV: which Lekta profile the works of a faculty follow by themselves. See README.md.
import { LEKTA_CATALOG } from "../lekta/index.ts";

import { REVIEWED_ROWS } from "./reviewed.ts";
import { PROFILE_ROWS } from "./rows.ts";

/**
 * The kinds of work of an assignment, each with the kind under which Lekta keeps its guidelines. Lekta
 * has none for an essay or a short paper: the student is offered those for a seminar paper and decides
 * (D-349), so they are never applied by themselves.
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
 *   confirmed only a part of them.
 * - `choose`: there are guidelines, but which hold depends on the study, or they are written for a
 *   seminar paper and the work is an essay or a short paper; nothing here picks one.
 * - `none`: no guidelines the server can serve.
 */
export type FacultyProfile =
  | {
      readonly kind: "one";
      readonly profileId: string;
      readonly confirmed: boolean;
    }
  | { readonly kind: "choose"; readonly profileIds: readonly string[] }
  | { readonly kind: "none" };

type Known = {
  readonly profiles: readonly Profile[];
  readonly reviewed: ReadonlySet<string>;
  readonly isServed: (profileId: string) => boolean;
};
const KNOWN: Known = {
  profiles: PROFILES,
  reviewed: REVIEWED,
  isServed: (id) => Object.hasOwn(LEKTA_CATALOG, id),
};

/** What the faculty (Lekta's unit id) has for this kind of work; a test may pass other profiles. */
export function facultyProfileOf(
  unitId: string,
  workType: FacultyWorkType,
  { profiles, reviewed, isServed }: Known = KNOWN,
): FacultyProfile {
  const kind = KIND_OF.get(workType) ?? "";
  const all = profiles.filter((p) => p.unit === unitId && p.kinds.includes(kind));
  const served = all.filter((p) => isServed(p.id));
  const [first] = served;
  if (first === undefined) return { kind: "none" };
  // Counted over every profile, also one without a package: then the served one is not the only one.
  const whole = all.length === 1 && reviewed.has(first.id) && first.status !== "research";
  if (!whole || workType === "essay" || workType === "short_paper")
    return { kind: "choose", profileIds: served.map((p) => p.id) };
  return { kind: "one", profileId: first.id, confirmed: first.status === "verified" };
}
