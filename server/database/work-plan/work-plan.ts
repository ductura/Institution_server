// SRV-F4-PM2-R15 (Ductus#2059; plan M5.14b, D-234): the database port of the plan
// of a work (20261220380000), the question, the purpose of each chapter and the
// glossary behind the panel "Struktura". Each call is one withActor transaction
// over one RPC of schema collaboration; the RPC decides who may: the student who
// owns the work, alone, decided on every call (C-23). Nothing here reads or
// writes the document. The answer is a closed status, never a database message
// or SQLSTATE: ZD401 is unauthenticated, ZD403 not_found (one answer for "not
// yours", "not there" and "no relation"), ZD422 invalid, anything else
// unavailable. A row of an unexpected shape is unavailable too.
//
// SRV-PLAN-VERZIJA (20261221240000): readVersioned and writeVersioned carry the
// version of the plan as decimal strings (a bigint, never a JS number); ZD409 is
// conflict, the write at a version that is no longer the plan's. read and write
// keep their answers: a plan emptied since reads as no plan.
import type { ActorTransaction, WithActor } from "../index.ts";

export type PlanPurpose = { readonly nodeId: string; readonly purpose: string };
export type PlanTerm = {
  readonly term: string;
  readonly definition: string;
  readonly kind: "term" | "abbreviation";
};
export type WorkPlan = {
  readonly question: string | null;
  readonly purposes: readonly PlanPurpose[];
  readonly terms: readonly PlanTerm[];
  readonly updatedAt: string | null;
};
export type WorkPlanInput = Pick<WorkPlan, "question" | "purposes" | "terms">;
/** The plan with its versions, canonical decimal strings up to 2^63 - 1. */
export type VersionedWorkPlan = WorkPlan & {
  readonly stateVersion: string;
  readonly lastClearedVersion: string;
};

export type WorkPlanRefusal = {
  readonly status: "unauthenticated" | "not_found" | "invalid" | "unavailable";
};
export type WorkPlanAnswer = { readonly status: "ok"; readonly plan: WorkPlan } | WorkPlanRefusal;
export type VersionedWorkPlanAnswer =
  | { readonly status: "ok"; readonly plan: VersionedWorkPlan }
  | { readonly status: "conflict" }
  | WorkPlanRefusal;

export type WorkPlanStore = {
  read(token: string, documentId: string): Promise<WorkPlanAnswer>;
  write(token: string, documentId: string, plan: WorkPlanInput): Promise<WorkPlanAnswer>;
  readVersioned(token: string, documentId: string): Promise<VersionedWorkPlanAnswer>;
  /** Accepted only while the plan is at `expectedStateVersion`; otherwise conflict. */
  writeVersioned(
    token: string,
    documentId: string,
    plan: WorkPlanInput,
    expectedStateVersion: string,
  ): Promise<VersionedWorkPlanAnswer>;
};

const COLUMNS = 'question, purposes, terms, updated_at AS "updatedAt"';
const VERSIONED = `${COLUMNS}, state_version::text AS "stateVersion", last_cleared_version::text AS "lastClearedVersion"`;
const SQL = {
  read: `SELECT ${COLUMNS} FROM collaboration.get_work_plan($1)`,
  write: `SELECT ${COLUMNS} FROM collaboration.put_work_plan($1, $2, $3::jsonb, $4::jsonb)`,
  readVersioned: `SELECT ${VERSIONED} FROM collaboration.get_work_plan($1)`,
  writeVersioned: `SELECT ${VERSIONED} FROM collaboration.put_work_plan_v($1, $2, $3::jsonb, $4::jsonb, $5::bigint)`,
} as const;

/** A canonical decimal version as the database writes a bigint. */
const VERSION = /^(?:0|[1-9][0-9]{0,18})$/u;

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

function refusal(thrown: unknown): WorkPlanRefusal | { readonly status: "conflict" } {
  const code = codeOf(thrown);
  if (code === "ZD409") return { status: "conflict" };
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

const EMPTY: WorkPlan = { question: null, purposes: [], terms: [], updatedAt: null };

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Malformed();
  return value as Record<string, unknown>;
}
const text = (value: unknown): string => {
  if (typeof value !== "string") throw new Malformed();
  return value;
};
function list(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Malformed();
  return value;
}

function toPlan(rows: readonly Record<string, unknown>[]): WorkPlan {
  if (rows.length === 0) return EMPTY;
  if (rows.length !== 1) throw new Malformed();
  const row = rows[0]!;
  const at = row["updatedAt"];
  // A plan emptied since keeps its version row: no question, no lists, no time.
  if (at === null) {
    if (row["question"] !== null || list(row["purposes"]).length + list(row["terms"]).length > 0) {
      throw new Malformed();
    }
    return EMPTY;
  }
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) throw new Malformed();
  return {
    question: row["question"] === null ? null : text(row["question"]),
    purposes: list(row["purposes"]).map((item) => {
      const e = object(item);
      return { nodeId: text(e["nodeId"]), purpose: text(e["purpose"]) };
    }),
    terms: list(row["terms"]).map((item) => {
      const e = object(item);
      const kind = e["kind"];
      if (kind !== "term" && kind !== "abbreviation") throw new Malformed();
      return { term: text(e["term"]), definition: text(e["definition"]), kind };
    }),
    updatedAt: at.toISOString(),
  };
}

function version(value: unknown): string {
  if (typeof value !== "string" || !VERSION.test(value)) throw new Malformed();
  return value;
}

/** No row is a work never written: version 0, nothing cleared. */
function toVersionedPlan(rows: readonly Record<string, unknown>[]): VersionedWorkPlan {
  if (rows.length === 0) return { ...EMPTY, stateVersion: "0", lastClearedVersion: "0" };
  const plan = toPlan(rows);
  const row = rows[0]!;
  const stateVersion = version(row["stateVersion"]);
  const lastClearedVersion = version(row["lastClearedVersion"]);
  if (BigInt(lastClearedVersion) > BigInt(stateVersion)) throw new Malformed();
  return { ...plan, stateVersion, lastClearedVersion };
}

export function createWorkPlanStore(withActor: WithActor): WorkPlanStore {
  async function run<Plan>(
    token: string,
    sql: string,
    params: unknown[],
    shape: (rows: readonly Record<string, unknown>[]) => Plan,
  ): Promise<{ readonly status: "ok"; readonly plan: Plan } | ReturnType<typeof refusal>> {
    try {
      return await withActor(token, async (tx: ActorTransaction) => ({
        status: "ok" as const,
        plan: shape((await tx.query<Record<string, unknown>>(sql, params)).rows),
      }));
    } catch (thrown) {
      return thrown instanceof Malformed ? { status: "unavailable" } : refusal(thrown);
    }
  }
  const args = (documentId: string, plan: WorkPlanInput) => [
    documentId,
    plan.question,
    JSON.stringify(plan.purposes),
    JSON.stringify(plan.terms),
  ];
  /** The old routes have no conflict: a ZD409 there is not theirs. */
  const unversioned = (answer: Awaited<ReturnType<typeof run<WorkPlan>>>): WorkPlanAnswer =>
    answer.status === "conflict" ? { status: "unavailable" } : answer;
  return {
    read: async (token, documentId) =>
      unversioned(await run(token, SQL.read, [documentId], toPlan)),
    write: async (token, documentId, plan) =>
      unversioned(await run(token, SQL.write, args(documentId, plan), toPlan)),
    readVersioned: (token, documentId) =>
      run(token, SQL.readVersioned, [documentId], toVersionedPlan),
    writeVersioned: async (token, documentId, plan, expectedStateVersion) => {
      // The route checks the version; here a malformed one is refused before the database.
      if (!VERSION.test(expectedStateVersion) || BigInt(expectedStateVersion) > 2n ** 63n - 1n) {
        return { status: "invalid" };
      }
      return run(
        token,
        SQL.writeVersioned,
        [...args(documentId, plan), expectedStateVersion],
        toVersionedPlan,
      );
    },
  };
}
