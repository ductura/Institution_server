// OC-9 and OC-45: migration 20270102250000. Two settings of an assignment, both off
// until its teacher sets them: whether the points of the marked levels are added and
// what a late submission loses. The teacher sets and reads them, a student of the
// assignment reads the late one, and a teacher of a work reads the sum and the
// account of its lateness. The arithmetic is server/domain/points-rule; nothing is
// saved from it. Who asks comes only from the session token; a refusal is not_found,
// the same as for what does not exist (C-23). A row the port cannot vouch for throws,
// so the route answers 503.

import {
  latePercent,
  pointsAfter,
  sumPoints,
  type LateDeduction,
  type PointsCriterion,
  type PointsSum,
} from "../../domain/index.ts";
import type { ActorTransaction, WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type PointsRuleValue = {
  readonly sumPoints: boolean;
  readonly lateDeduction: LateDeduction | null;
};
export type StudentPointsRule = {
  readonly lateDeduction: LateDeduction | null;
  /** ISO time since which the late rule stands; null while none was ever set. */
  readonly lateDeductionSetAt: string | null;
};
export type PointsRule = PointsRuleValue & StudentPointsRule;

type Refused = { readonly status: "unauthorized" | "not_found" | "invalid_input" };
export type PointsRuleResult = { readonly status: "read"; readonly rule: PointsRule } | Refused;
export type StudentPointsRuleResult =
  { readonly status: "read"; readonly rule: StudentPointsRule } | Refused;

export type LateDeductionView = {
  readonly submissionId: string;
  readonly attempt: number;
  readonly requestedAt: string;
  readonly dueAt: string;
  /** Whole seconds, rounded up. */
  readonly lateBySeconds: number;
  /** The late rule at dueAt; null when there was none. */
  readonly rule: { readonly deduction: LateDeduction; readonly setAt: string } | null;
  readonly proposal: {
    readonly percent: number;
    readonly points: number | null;
    readonly pointsAfter: number | null;
  } | null;
};
export type WorkPoints = {
  readonly sum: ({ readonly rubricVersion: number } & PointsSum) | null;
  readonly late:
    | { readonly withheld: false; readonly submissions: readonly LateDeductionView[] }
    /** The names of the assignment are hidden: whether anything was late may not leave. */
    | { readonly withheld: true };
};
export type WorkPointsResult = { readonly status: "read"; readonly work: WorkPoints } | Refused;

export type PointsRulePort = {
  /** The teacher of the assignment sets both; the settings in force again change nothing. */
  set(token: string, assignmentId: string, value: PointsRuleValue): Promise<PointsRuleResult>;
  readAsTeacher(token: string, assignmentId: string): Promise<PointsRuleResult>;
  /** A student of the assignment reads the late rule. */
  read(token: string, assignmentId: string): Promise<StudentPointsRuleResult>;
  /** A teacher of the work reads the sum of the own marks and the account of lateness. */
  work(token: string, documentId: string): Promise<WorkPointsResult>;
};

const COLUMNS = `kind, percent, after_hours AS "afterHours", deduction_set_at AS "setAt"`;
const SET_SQL = `SELECT sum_points AS "sumPoints", ${COLUMNS}
  FROM institution.set_assignment_points_rule($1::uuid, $2::boolean, $3::text, $4::integer, $5::integer)`;
const TEACHER_SQL = `SELECT outcome, sum_points AS "sumPoints", ${COLUMNS}
  FROM app.teacher_assignment_points_rule($1::uuid)`;
const STUDENT_SQL = `SELECT outcome, ${COLUMNS} FROM app.my_assignment_points_rule($1::uuid)`;
const LATE_SQL = `SELECT submission_id::text AS "submissionId", attempt, requested_at AS "requestedAt",
       due_at AS "dueAt", ${COLUMNS}
  FROM app.teacher_work_late_deductions($1)`;
const POINTS_SQL = `SELECT sum_points AS "sumPoints", rubric_version AS "rubricVersion", criteria,
       late_withheld AS "lateWithheld"
  FROM app.teacher_work_points($1)`;
const LOWER_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type Row = Readonly<Record<string, unknown>>;

const malformed = (): never => {
  throw new Error("Invalid points rule response");
};
const isInstant = (value: unknown): value is Date =>
  value instanceof Date && !Number.isNaN(value.getTime());

async function oneRow(tx: ActorTransaction, sql: string, values: readonly unknown[]): Promise<Row> {
  const { rows } = await tx.query<Row>(sql, values);
  return rows.length === 1 ? rows[0]! : malformed();
}

function deductionOf({ kind, percent, afterHours }: Row): LateDeduction | null {
  if (kind === null && percent === null && afterHours === null) return null;
  if (typeof percent !== "number") return malformed();
  if (kind === "per_day" && afterHours === null) return { kind, percent };
  if (kind === "threshold" && typeof afterHours === "number") return { kind, afterHours, percent };
  return malformed();
}

function studentRuleOf(row: Row): StudentPointsRule {
  const lateDeduction = deductionOf(row);
  if (row.setAt === null && lateDeduction === null)
    return { lateDeduction, lateDeductionSetAt: null };
  if (!isInstant(row.setAt)) return malformed();
  return { lateDeduction, lateDeductionSetAt: row.setAt.toISOString() };
}

function ruleOf(row: Row): PointsRule {
  if (typeof row.sumPoints !== "boolean") return malformed();
  return { sumPoints: row.sumPoints, ...studentRuleOf(row) };
}

const isCriterion = (value: unknown): value is PointsCriterion => {
  const { id, level, points } = (value ?? {}) as Row;
  return (
    typeof id === "string" &&
    (level === null || level === 0 || level === 1 || level === 2) &&
    (points === null ||
      (Array.isArray(points) && points.length === 3 && points.every((n) => typeof n === "number")))
  );
};

function sumOf({ sumPoints: on, rubricVersion, criteria }: Row): WorkPoints["sum"] {
  if (on === false) return null;
  if (
    on !== true ||
    typeof rubricVersion !== "number" ||
    !Array.isArray(criteria) ||
    !criteria.every(isCriterion)
  ) {
    return malformed();
  }
  const sum = sumPoints(criteria);
  return sum === null ? null : { rubricVersion, ...sum };
}

function lateOf(row: Row, sum: WorkPoints["sum"]): LateDeductionView {
  const { submissionId, attempt, requestedAt, dueAt } = row;
  if (
    typeof submissionId !== "string" ||
    typeof attempt !== "number" ||
    !isInstant(requestedAt) ||
    !isInstant(dueAt) ||
    requestedAt.getTime() < dueAt.getTime()
  ) {
    return malformed();
  }
  // As the late-rule port: a click in the same millisecond is still late.
  const lateBySeconds = Math.max(1, Math.ceil((requestedAt.getTime() - dueAt.getTime()) / 1000));
  const { lateDeduction: deduction, lateDeductionSetAt: setAt } = studentRuleOf(row);
  const rule = deduction === null || setAt === null ? null : { deduction, setAt };
  const points = sum !== null && sum.missing.length === 0 ? sum.points : null;
  const percent = rule === null ? 0 : latePercent(rule.deduction, lateBySeconds);
  return {
    submissionId,
    attempt,
    requestedAt: requestedAt.toISOString(),
    dueAt: dueAt.toISOString(),
    lateBySeconds,
    rule,
    proposal:
      rule === null
        ? null
        : {
            percent,
            points,
            pointsAfter: points === null ? null : pointsAfter(points, percent),
          },
  };
}

function refusalOf(error: unknown): Refused | undefined {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "ZD401") return { status: "unauthorized" };
  if (code === "ZD403") return { status: "not_found" };
  if (code === "ZD422") return { status: "invalid_input" };
  return undefined;
}

async function refused<T>(run: () => Promise<T>): Promise<T | Refused> {
  try {
    return await run();
  } catch (error) {
    const refusal = refusalOf(error);
    if (refusal !== undefined) return refusal;
    throw error;
  }
}

const same = (a: LateDeduction | null, b: LateDeduction | null): boolean =>
  a?.kind === b?.kind &&
  a?.percent === b?.percent &&
  (a?.kind === "threshold" ? a.afterHours : null) ===
    (b?.kind === "threshold" ? b.afterHours : null);

export function createPointsRulePort(withActor: WithActor): PointsRulePort {
  const readWith = async <T>(
    sql: string,
    token: string,
    assignmentId: string,
    of: (row: Row) => T,
  ): Promise<{ readonly status: "read"; readonly rule: T } | Refused> => {
    if (!LOWER_UUID.test(assignmentId)) return { status: "not_found" };
    return refused(() =>
      withActor(token, async (tx) => {
        const row = await oneRow(tx, sql, [assignmentId]);
        if (row.outcome === "not_found") return { status: "not_found" as const };
        if (row.outcome !== "found") return malformed();
        return { status: "read" as const, rule: of(row) };
      }),
    );
  };
  return {
    async set(token, assignmentId, { sumPoints: on, lateDeduction: late }) {
      if (!LOWER_UUID.test(assignmentId)) return { status: "not_found" };
      return refused(() =>
        withActor(token, async (tx) => {
          const row = await oneRow(tx, SET_SQL, [
            assignmentId,
            on,
            late?.kind ?? null,
            late?.percent ?? null,
            late?.kind === "threshold" ? late.afterHours : null,
          ]);
          const rule = ruleOf(row);
          // Confirmed inside the transaction, so another answer rolls the write back.
          if (rule.sumPoints !== on || !same(rule.lateDeduction, late)) {
            throw new Error("Unconfirmed points rule change");
          }
          return { status: "read" as const, rule };
        }),
      );
    },
    readAsTeacher: (token, assignmentId) => readWith(TEACHER_SQL, token, assignmentId, ruleOf),
    read: (token, assignmentId) => readWith(STUDENT_SQL, token, assignmentId, studentRuleOf),
    async work(token, documentId) {
      return refused(() =>
        withWork(withActor, token, documentId, async (tx, { id }) => {
          const { rows } = await tx.query<Row>(LATE_SQL, [id]);
          // Read after the submissions, so names hidden meanwhile are never given.
          const row = await oneRow(tx, POINTS_SQL, [id]);
          const sum = sumOf(row);
          if (typeof row.lateWithheld !== "boolean") return malformed();
          return {
            status: "read" as const,
            work: {
              sum,
              late: row.lateWithheld
                ? { withheld: true as const }
                : { withheld: false as const, submissions: rows.map((r) => lateOf(r, sum)) },
            },
          };
        }),
      );
    },
  };
}
