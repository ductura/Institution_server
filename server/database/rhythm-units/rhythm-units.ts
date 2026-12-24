// RITAM-ROK-SRV, part B: the faculty's switch of the rhythm of typing, for the institution's
// administrator (institution.admin_rhythm_units, institution.admin_switch_rhythm_unit,
// 20261227496000). Who may and what is a unit of the institution is the database's; a row outside
// the expected shape throws.
import type { WithActor } from "../index.ts";

export type RhythmUnit = {
  /** Null, with the name: the courses the university runs itself or of no known faculty. */
  readonly unitId: string | null;
  readonly name: string | null;
  readonly enabled: boolean;
  readonly changedByName: string | null;
  /** Null while nobody changed it. */
  readonly changedAt: string | null;
};

type Refusal = { readonly status: "unauthorized" | "forbidden" | "invalid_input" };
export type RhythmUnitsResult =
  { readonly status: "ok"; readonly units: readonly RhythmUnit[] } | Refusal;
export type RhythmUnitChange = { readonly status: "written" } | Refusal;

const LIST_SQL = `SELECT u.unit_id AS "unitId", u.unit_name AS "name", u.enabled,
       u.changed_by_name AS "changedByName", u.changed_at AS "changedAt"
  FROM institution.admin_rhythm_units() WITH ORDINALITY
       AS u(unit_id, unit_name, enabled, changed_by_name, changed_at, n) ORDER BY u.n`;
const SWITCH_SQL = "SELECT institution.admin_switch_rhythm_unit($1::text, $2::boolean)";

const REFUSALS = new Map<unknown, Refusal>([
  ["ZD401", { status: "unauthorized" }],
  ["ZD403", { status: "forbidden" }],
  ["ZD422", { status: "invalid_input" }],
]);

async function refusing<T>(work: () => Promise<T>): Promise<T | Refusal> {
  try {
    return await work();
  } catch (error) {
    const code =
      error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
    const refusal = REFUSALS.get(code);
    if (refusal !== undefined) return refusal;
    throw error;
  }
}

const isTextOrNull = (value: unknown): value is string | null =>
  value === null || (typeof value === "string" && value !== "");

function unitOf(row: Record<string, unknown>): RhythmUnit {
  const { unitId, name, enabled, changedByName, changedAt } = row;
  if (
    !isTextOrNull(unitId) ||
    !isTextOrNull(name) ||
    (unitId === null) !== (name === null) ||
    typeof enabled !== "boolean" ||
    !isTextOrNull(changedByName) ||
    !(changedAt === null || changedAt instanceof Date) ||
    (changedAt === null && (!enabled || changedByName !== null))
  ) {
    throw new Error("unconfirmed rhythm unit");
  }
  return { unitId, name, enabled, changedByName, changedAt: changedAt?.toISOString() ?? null };
}

export function createRhythmUnits(withActor: WithActor) {
  return {
    /** The switch of every unit of the caller's institution, in the order of the database. */
    list(token: string): Promise<RhythmUnitsResult> {
      return refusing(() =>
        withActor(token, async (tx) => {
          const { rows } = await tx.query<Record<string, unknown>>(LIST_SQL);
          return { status: "ok", units: rows.map(unitOf) } as const;
        }),
      );
    },

    /** Switches one unit; the same state again is no second record. */
    set(token: string, unitId: string | null, enabled: boolean): Promise<RhythmUnitChange> {
      return refusing(() =>
        withActor(token, async (tx) => {
          await tx.query(SWITCH_SQL, [unitId, enabled]);
          return { status: "written" } as const;
        }),
      );
    },
  };
}

export type RhythmUnits = ReturnType<typeof createRhythmUnits>;
