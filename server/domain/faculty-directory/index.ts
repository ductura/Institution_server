// FAK-1-SRV: the faculty directory. See README.md.
import { UNIT_ROWS, UNIVERSITIES } from "./directory.ts";

export type FacultyUnit = {
  /** Lekta's unit id, for example "fsb". */
  readonly id: string;
  readonly name: string;
  /** Null for an institution that is not part of a university. */
  readonly university: string | null;
  /** The unit's own AAI@EduHr domain; null when it has none. */
  readonly homeOrg: string | null;
};

/**
 * What a home organisation says about the faculty.
 * - `one`: exactly this faculty.
 * - `several`: a university whose listed units have no domain of their own; the person belongs to
 *   one or more of them (or to none), and nothing here may pick one.
 * - `unknown`: not in the directory.
 */
export type HomeOrgFaculty =
  | { readonly kind: "one"; readonly unit: FacultyUnit }
  | {
      readonly kind: "several";
      readonly university: string;
      readonly units: readonly FacultyUnit[];
    }
  | { readonly kind: "unknown" };

export const FACULTY_UNITS: readonly FacultyUnit[] = Object.freeze(
  UNIT_ROWS.map(({ id, name, university, homeOrg }) =>
    Object.freeze({
      id,
      name,
      university: university === null ? null : (UNIVERSITIES[university] ?? null),
      homeOrg,
    }),
  ),
);

const BY_ID: ReadonlyMap<string, FacultyUnit> = new Map(FACULTY_UNITS.map((u) => [u.id, u]));

const BY_HOME_ORG: ReadonlyMap<string, HomeOrgFaculty> = new Map([
  ...FACULTY_UNITS.flatMap((unit): [string, HomeOrgFaculty][] =>
    unit.homeOrg === null ? [] : [[unit.homeOrg, Object.freeze({ kind: "one", unit })]],
  ),
  ...Object.entries(UNIVERSITIES).map(([domain, university]): [string, HomeOrgFaculty] => [
    domain,
    Object.freeze({
      kind: "several",
      university,
      units: Object.freeze(
        FACULTY_UNITS.filter((u) => u.university === university && u.homeOrg === null),
      ),
    }),
  ]),
]);

const UNKNOWN: HomeOrgFaculty = Object.freeze({ kind: "unknown" });

/** The unit with this id, or null. */
export function facultyUnit(id: string): FacultyUnit | null {
  return BY_ID.get(id) ?? null;
}

/** The unit or units behind a home organisation, compared whole and in lower case, as identity.open_session does. */
export function facultyOfHomeOrg(homeOrg: string | null): HomeOrgFaculty {
  if (homeOrg === null) return UNKNOWN;
  return BY_HOME_ORG.get(homeOrg.replace(/[A-Z]/g, (c) => c.toLowerCase())) ?? UNKNOWN;
}

/** Units that no home organisation leads to; the list has neither them nor a university of theirs. */
export const UNITS_WITHOUT_HOME_ORG: readonly string[] = Object.freeze(
  FACULTY_UNITS.filter((u) => u.homeOrg === null && u.university === null).map((u) => u.id),
);
