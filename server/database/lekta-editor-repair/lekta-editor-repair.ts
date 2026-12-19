// LM-POPRAVI-SRV (migration 20261225550000_lekta_editor_repair.sql): the port of the per-faculty
// setting "Lekta's repair in the editor". Every read and write goes through an RPC, never the
// table, and the account comes only from the session. The database decides who may: only the
// application administrator reads every faculty and changes one; any signed-in account reads its
// own faculty's setting.
//
// Refusals are outcomes, never thrown: ZD401 unauthorized; ZD403 forbidden (list, change);
// ZD422 invalid_input (change). Anything else is thrown, and so is an answer of another shape.
import type { WithActor } from "../index.ts";

export type LektaEditorRepairFaculty = {
  readonly slug: string;
  readonly displayName: string;
  readonly enabled: boolean;
  readonly changedAt: string | null;
};
export type LektaEditorRepairState = {
  readonly enabled: boolean;
  readonly changedAt: string | null;
};

type Unauthorized = { readonly status: "unauthorized" };
type Forbidden = { readonly status: "forbidden" };
export type LektaEditorRepairList =
  | { readonly status: "listed"; readonly faculties: readonly LektaEditorRepairFaculty[] }
  | Unauthorized
  | Forbidden;
export type LektaEditorRepairChange =
  { readonly status: "saved" } | Unauthorized | Forbidden | { readonly status: "invalid_input" };
export type LektaEditorRepairRead =
  ({ readonly status: "read" } & LektaEditorRepairState) | Unauthorized;

export type LektaEditorRepair = {
  list(token: string): Promise<LektaEditorRepairList>;
  set(token: string, slug: string, enabled: boolean): Promise<LektaEditorRepairChange>;
  mine(token: string): Promise<LektaEditorRepairRead>;
};

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;
const LIST_SQL = `SELECT slug, display_name AS "displayName", enabled,
  to_char(changed_at AT TIME ZONE 'UTC', ${ISO}) AS "changedAt"
  FROM institution.lekta_editor_repairs()`;
const SET_SQL = "SELECT institution.set_lekta_editor_repair($1::text, $2::boolean)";
const MINE_SQL = `SELECT enabled, to_char(changed_at AT TIME ZONE 'UTC', ${ISO}) AS "changedAt"
  FROM institution.my_lekta_editor_repair()`;

const SLUG = /^[a-z0-9-]{2,32}$/u;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/u;

type Row = Record<string, unknown>;

function changedAtOf(value: unknown): value is string | null {
  return value === null || (typeof value === "string" && INSTANT.test(value));
}

/** One row of the list, checked; any other shape throws. */
export function repairFacultyOf(row: Row | undefined): LektaEditorRepairFaculty {
  if (
    row === undefined ||
    typeof row.slug !== "string" ||
    !SLUG.test(row.slug) ||
    typeof row.displayName !== "string" ||
    row.displayName === "" ||
    typeof row.enabled !== "boolean" ||
    !changedAtOf(row.changedAt)
  ) {
    throw new Error("lektaEditorRepair: malformed row");
  }
  return {
    slug: row.slug,
    displayName: row.displayName,
    enabled: row.enabled,
    changedAt: row.changedAt,
  };
}

/** The one row of the caller's own setting, checked; any other shape throws. */
export function repairStateOf(rows: readonly Row[]): LektaEditorRepairState {
  const row = rows[0];
  if (
    rows.length !== 1 ||
    row === undefined ||
    typeof row.enabled !== "boolean" ||
    !changedAtOf(row.changedAt)
  ) {
    throw new Error("lektaEditorRepair: malformed row");
  }
  return { enabled: row.enabled, changedAt: row.changedAt };
}

function codeOf(error: unknown): unknown {
  return (error as { code?: unknown } | null)?.code;
}

export function createLektaEditorRepair(withActor: WithActor): LektaEditorRepair {
  return {
    async list(token) {
      try {
        const faculties = await withActor(token, async (tx) =>
          (await tx.query<Row>(LIST_SQL)).rows.map((row) => repairFacultyOf(row)),
        );
        return { status: "listed", faculties };
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD401") return { status: "unauthorized" };
        if (code === "ZD403") return { status: "forbidden" };
        throw error;
      }
    },
    async set(token, slug, enabled) {
      try {
        await withActor(token, async (tx) => {
          await tx.query(SET_SQL, [slug, enabled]);
        });
        return { status: "saved" };
      } catch (error) {
        const code = codeOf(error);
        if (code === "ZD401") return { status: "unauthorized" };
        if (code === "ZD403") return { status: "forbidden" };
        if (code === "ZD422") return { status: "invalid_input" };
        throw error;
      }
    },
    async mine(token) {
      try {
        const state = await withActor(token, async (tx) =>
          repairStateOf((await tx.query<Row>(MINE_SQL)).rows),
        );
        return { status: "read", ...state };
      } catch (error) {
        if (codeOf(error) === "ZD401") return { status: "unauthorized" };
        throw error;
      }
    },
  };
}
