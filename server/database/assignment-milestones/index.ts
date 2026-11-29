// FUN-PLANER-SRV (meduroci-zadatka-ruta; Ductus#2063): the database port of the milestones
// (interim deadlines) of a course assignment, over the two RPCs of 20261221140000
// (FUN-PLANER-BAZA): app.read_assignment_milestones and app.replace_assignment_milestones.
// Each call is one withActor transaction over one RPC; the RPC decides who may (the teacher of
// the course of a course assignment, C-23) and checks the list. The answer is a closed status,
// never a database message or SQLSTATE: ZD401 unauthenticated, ZD404 not_found (one answer for
// "not yours", "not there", "a mentorship assignment" and "no relation"), ZD409 conflict (a
// milestone some work submitted or has a state for would be removed), ZD422 invalid, anything
// else unavailable. A row of an unexpected shape is unavailable too.
import type { ActorTransaction, WithActor } from "../index.ts";

export type AssignmentMilestoneRow = {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  /** The instant in UTC, as Date.toISOString writes it. */
  readonly dueAt: string;
};
export type AssignmentMilestoneChange = {
  readonly id?: string;
  readonly title: string;
  readonly description?: string;
  readonly dueAt: string;
};

export type AssignmentMilestonesRefusal = {
  readonly status: "unauthenticated" | "not_found" | "conflict" | "invalid" | "unavailable";
};
export type AssignmentMilestonesAnswer =
  | { readonly status: "ok"; readonly milestones: readonly AssignmentMilestoneRow[] }
  | AssignmentMilestonesRefusal;

export type AssignmentMilestonesStore = {
  read(token: string, assignmentId: string): Promise<AssignmentMilestonesAnswer>;
  replace(
    token: string,
    assignmentId: string,
    milestones: readonly AssignmentMilestoneChange[],
  ): Promise<AssignmentMilestonesAnswer>;
};

const COLUMNS = 'id::text AS id, "position", title, description, due_at AS "dueAt"';
const SQL = {
  read: `SELECT ${COLUMNS} FROM app.read_assignment_milestones($1::uuid)`,
  replace: `SELECT ${COLUMNS} FROM app.replace_assignment_milestones($1::uuid, $2::jsonb)`,
} as const;

/** Thrown inside the transaction for a row of an unexpected shape. */
class Malformed extends Error {}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

const REFUSALS = new Map<unknown, AssignmentMilestonesRefusal["status"]>([
  ["ZD401", "unauthenticated"],
  ["ZD404", "not_found"],
  ["ZD409", "conflict"],
  ["ZD422", "invalid"],
]);

function refusal(thrown: unknown): AssignmentMilestonesRefusal {
  return { status: REFUSALS.get(codeOf(thrown)) ?? "unavailable" };
}

const text = (value: unknown): string => {
  if (typeof value !== "string") throw new Malformed();
  return value;
};

/** The rows in their order; positions are 1, 2, 3 ... as the RPC returns them. */
function toList(rows: readonly Record<string, unknown>[]): AssignmentMilestoneRow[] {
  return rows.map((row, index) => {
    const at = row["dueAt"];
    if (row["position"] !== index + 1) throw new Malformed();
    if (!(at instanceof Date) || Number.isNaN(at.getTime())) throw new Malformed();
    return {
      id: text(row["id"]),
      title: text(row["title"]),
      description: text(row["description"]),
      dueAt: at.toISOString(),
    };
  });
}

export function createAssignmentMilestonesStore(withActor: WithActor): AssignmentMilestonesStore {
  async function run(
    token: string,
    sql: string,
    params: unknown[],
  ): Promise<AssignmentMilestonesAnswer> {
    try {
      return await withActor(token, async (tx: ActorTransaction) => ({
        status: "ok" as const,
        milestones: toList((await tx.query<Record<string, unknown>>(sql, params)).rows),
      }));
    } catch (thrown) {
      return thrown instanceof Malformed ? { status: "unavailable" } : refusal(thrown);
    }
  }
  return {
    read: (token, assignmentId) => run(token, SQL.read, [assignmentId]),
    replace: (token, assignmentId, milestones) =>
      run(token, SQL.replace, [assignmentId, JSON.stringify(milestones)]),
  };
}
