// SRV-STU-PLAN (stu-plan-srv): the port of institution.student_task_plan() and
// institution.set_student_task_plan() (20261225100000), the caller's own plan of steps for one
// assignment, and of the deadline and word range behind the automatic plan
// (institution.student_task_plan_basis, 20261227970000). One withActor transaction per call. Who asks
// comes only from the session token; the database keeps the plan to its owner (forced RLS) and to
// the student of the work: open in the assignment's course, or in its active mentorship.
//
// A row is checked whole: one the port cannot vouch for makes the call unavailable. No row is
// not_found: a teacher, another course, another institution and an unknown assignment are the same.
import { suggestPlanBackwards, zagrebWall } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";

export type TaskPlanStep = {
  readonly id: string;
  readonly text: string;
  readonly done: boolean;
  readonly day?: string;
};

export type TaskPlan = { readonly steps: readonly TaskPlanStep[]; readonly stateVersion: string };

export type TaskPlanSuggestion =
  | {
      readonly status: "planned";
      readonly wordGoal: number;
      readonly today: string;
      readonly deadlineDay: string;
      readonly steps: readonly { readonly day: string; readonly words: number }[];
    }
  | {
      readonly status: "deadline_passed" | "no_goal";
      readonly today: string;
      readonly deadlineDay: string;
    };

type Failure = { readonly status: "unauthenticated" | "not_found" | "unavailable" };
export type TaskPlanRead = { readonly status: "ok"; readonly plan: TaskPlan } | Failure;
export type TaskPlanWrite =
  | { readonly status: "ok"; readonly plan: TaskPlan }
  | { readonly status: "conflict" | "invalid" }
  | Failure;
export type TaskPlanSuggestionRead =
  { readonly status: "ok"; readonly suggestion: TaskPlanSuggestion } | Failure;

export type StudentTaskPlanPort = {
  readonly read: (token: string, assignmentId: string) => Promise<TaskPlanRead>;
  readonly write: (
    token: string,
    assignmentId: string,
    expectedStateVersion: string,
    steps: readonly TaskPlanStep[],
  ) => Promise<TaskPlanWrite>;
  /** `wordGoal` null: the assignment's word range (its minimum, else its maximum). */
  readonly suggest: (
    token: string,
    assignmentId: string,
    wordGoal: number | null,
  ) => Promise<TaskPlanSuggestionRead>;
};

const READ_SQL = `SELECT p.steps AS "steps", p.state_version::text AS "stateVersion"
  FROM institution.student_task_plan($1) p`;
const WRITE_SQL = `SELECT w.status AS "status", w.steps AS "steps", w.state_version::text AS "stateVersion"
  FROM institution.set_student_task_plan($1, $2::bigint, $3::jsonb) w`;
const BASIS_SQL = `SELECT w.word_min AS "wordMin", w.word_max AS "wordMax", w.due_at AS "dueAt",
  to_char(w.today, 'YYYY-MM-DD') AS "today"
  FROM institution.student_task_plan_basis($1) w`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const VERSION = /^(0|[1-9]\d{0,18})$/u;
const MAX_VERSION = 9_223_372_036_854_775_807n;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const STEP_ID = /^[A-Za-z0-9_-]{1,32}$/u;
const MAX_STEPS = 20;
const MAX_WORDS = 1_000_000;

function isVersion(value: unknown): value is string {
  return typeof value === "string" && VERSION.test(value) && BigInt(value) <= MAX_VERSION;
}

/** The steps as the database keeps them, or null when they are not the shape it checks. */
function stepsOf(value: unknown): TaskPlanStep[] | null {
  if (!Array.isArray(value) || value.length > MAX_STEPS) return null;
  const steps: TaskPlanStep[] = [];
  const seen = new Set<string>();
  for (const item of value as unknown[]) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return null;
    const { id, text, done, day, ...rest } = item as Record<string, unknown>;
    if (
      Object.keys(rest).length !== 0 ||
      typeof id !== "string" ||
      !STEP_ID.test(id) ||
      seen.has(id) ||
      typeof text !== "string" ||
      text.length === 0 ||
      typeof done !== "boolean" ||
      (day !== undefined && (typeof day !== "string" || !DAY.test(day)))
    ) {
      return null;
    }
    seen.add(id);
    steps.push(day === undefined ? { id, text, done } : { id, text, done, day });
  }
  return steps;
}

function planOf(steps: unknown, stateVersion: unknown): TaskPlan | null {
  const checked = stepsOf(steps);
  return checked === null || !isVersion(stateVersion) ? null : { steps: checked, stateVersion };
}

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

function failure(thrown: unknown): Failure | { readonly status: "invalid" } {
  const code = codeOf(thrown);
  if (code === "ZD401") return { status: "unauthenticated" };
  if (code === "ZD422") return { status: "invalid" };
  return { status: "unavailable" };
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

/** The Europe/Zagreb calendar day of an instant. */
function zagrebDay(at: Date): string {
  const wall = zagrebWall(at.getTime());
  return `${pad(wall.year, 4)}-${pad(wall.month, 2)}-${pad(wall.day, 2)}`;
}

function goalOf(value: unknown): number | null | undefined {
  if (value === null) return null;
  return Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= MAX_WORDS
    ? (value as number)
    : undefined;
}

export function createStudentTaskPlanPort(withActor: WithActor): StudentTaskPlanPort {
  return {
    async read(token, assignmentId) {
      if (!UUID.test(assignmentId)) return { status: "not_found" };
      try {
        return await withActor(token, async (tx): Promise<TaskPlanRead> => {
          const { rows } = await tx.query<Record<string, unknown>>(READ_SQL, [assignmentId]);
          if (rows.length === 0) return { status: "not_found" };
          const plan = rows.length === 1 ? planOf(rows[0]!.steps, rows[0]!.stateVersion) : null;
          return plan === null ? { status: "unavailable" } : { status: "ok", plan };
        });
      } catch (thrown) {
        const out = failure(thrown);
        return out.status === "invalid" ? { status: "unavailable" } : out;
      }
    },

    async write(token, assignmentId, expectedStateVersion, steps) {
      if (!UUID.test(assignmentId)) return { status: "not_found" };
      if (!isVersion(expectedStateVersion) || stepsOf(steps) === null) return { status: "invalid" };
      try {
        return await withActor(token, async (tx): Promise<TaskPlanWrite> => {
          const { rows } = await tx.query<Record<string, unknown>>(WRITE_SQL, [
            assignmentId,
            expectedStateVersion,
            JSON.stringify(steps),
          ]);
          if (rows.length === 0) return { status: "not_found" };
          const row = rows.length === 1 ? rows[0]! : null;
          if (row === null) return { status: "unavailable" };
          // A conflict answers the plan kept, which is of no use to the caller: read it again.
          if (row.status === "conflict") return { status: "conflict" };
          const plan = row.status === "ok" ? planOf(row.steps, row.stateVersion) : null;
          return plan === null ? { status: "unavailable" } : { status: "ok", plan };
        });
      } catch (thrown) {
        return failure(thrown);
      }
    },

    async suggest(token, assignmentId, wordGoal) {
      if (!UUID.test(assignmentId)) return { status: "not_found" };
      if (wordGoal !== null && goalOf(wordGoal) === undefined) return { status: "unavailable" };
      try {
        return await withActor(token, async (tx): Promise<TaskPlanSuggestionRead> => {
          const { rows } = await tx.query<Record<string, unknown>>(BASIS_SQL, [assignmentId]);
          if (rows.length === 0) return { status: "not_found" };
          const row = rows.length === 1 ? rows[0]! : null;
          const { wordMin, wordMax, dueAt, today } = row ?? {};
          const min = goalOf(wordMin);
          const max = goalOf(wordMax);
          if (
            row === null ||
            min === undefined ||
            max === undefined ||
            !(dueAt instanceof Date) ||
            !Number.isFinite(dueAt.getTime()) ||
            typeof today !== "string" ||
            !DAY.test(today)
          ) {
            return { status: "unavailable" };
          }
          const deadlineDay = zagrebDay(dueAt);
          const goal = wordGoal ?? min ?? max;
          if (goal === null) {
            return { status: "ok", suggestion: { status: "no_goal", today, deadlineDay } };
          }
          const plan = suggestPlanBackwards({ wordGoal: goal, today, deadlineDay });
          if (plan.status === "invalid_input") return { status: "unavailable" };
          if (plan.status === "deadline_passed") {
            return {
              status: "ok",
              suggestion: { status: "deadline_passed", today, deadlineDay },
            };
          }
          return {
            status: "ok",
            suggestion: {
              status: "planned",
              wordGoal: goal,
              today,
              deadlineDay,
              steps: plan.steps,
            },
          };
        });
      } catch (thrown) {
        const out = failure(thrown);
        return out.status === "invalid" ? { status: "unavailable" } : out;
      }
    },
  };
}
