// FAK-1-SRV: which faculty (Lekta's unit) stands behind the AAI@EduHr home organisation of a person.
// The data is directory.json: unit ids and names follow Lekta's catalogue; the domains were copied from
// the public list of home institutions the file names. A domain is written only where the list names
// that institution. That hrEduPersonHomeOrg holds this domain is Srce's own definition:
// https://www.aaiedu.hr/sheme/atributi/person/hrEduPersonHomeOrg.
import data from "./directory.json" with { type: "json" };

/** `university` is the domain of its university; `homeOrg` is null when the list has no row for the unit. */
export type UnitRow = {
  readonly id: string;
  readonly name: string;
  readonly university: string | null;
  readonly homeOrg: string | null;
};

/** The universities with faculties of their own, by the domain the list gives the university itself. */
export const UNIVERSITIES: Readonly<Record<string, string>> = data.universities;

export const UNIT_ROWS: readonly UnitRow[] = data.units;
