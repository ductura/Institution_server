// The faculty's switch of the rhythm of typing, on the dev fake server (RITAM-ROK-SRV, part B:
// institution.admin-rhythm-units.get and institution.admin-rhythm-unit.put). The fake institution is
// a university of three invented units (course-unit-routes.ts), so it also has the row without a
// unit. Everything is on until an administrator switches it off. The real rules are
// institution.admin_rhythm_units and institution.admin_switch_rhythm_unit (20261227496000).
import { UNITS } from "./course-unit-routes.ts";
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";

type UnitSwitch = { enabled: boolean; changedByName: string; changedAt: string };
const SWITCHES = new WeakMap<State, Map<string | null, UnitSwitch>>();

/** When the faculty that runs the course switched the recording off; null while it did not. */
export function rhythmOffSince(state: State, courseId: string | undefined): string | null {
  const unitId = state.courses.find((c) => c.id === courseId)?.unitId ?? null;
  const row = SWITCHES.get(state)?.get(unitId);
  return row === undefined || row.enabled ? null : row.changedAt;
}

export const RHYTHM_UNIT_HANDLERS: Handlers = {
  "institution.admin-rhythm-units.get": ({ state, account }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const units = [...UNITS, { unitId: null, name: null }].map((unit) => {
      const row = SWITCHES.get(state)?.get(unit.unitId);
      return {
        ...unit,
        enabled: row?.enabled ?? true,
        changedByName: row?.changedByName ?? null,
        changedAt: row?.changedAt ?? null,
      };
    });
    return { status: 200, body: { units } };
  },
  "institution.admin-rhythm-unit.put": ({ state, account, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const { unitId, enabled } = body;
    if (unitId !== null && !UNITS.some((u) => u.unitId === unitId)) {
      return { error: "invalid_input" };
    }
    const rows = SWITCHES.get(state) ?? new Map<string | null, UnitSwitch>();
    SWITCHES.set(state, rows);
    if ((rows.get(unitId)?.enabled ?? true) !== enabled) {
      rows.set(unitId, {
        enabled,
        changedByName: `${account.givenName} ${account.familyName}`,
        changedAt: now.toISOString(),
      });
    }
    return { status: 200, body: { unitId, enabled } };
  },
};
