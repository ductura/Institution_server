import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";

// SRV-STU-PLAN (stu-plan-srv): the student's own plan of steps and the automatic plan on the dev
// fake server. A student of the assignment's course keeps the plan, per student and assignment, in
// memory; anyone else, an unknown and a foreign assignment read the same 404. The real rules are
// 20261225100000_student_task_plan.sql, server/database/student-task-plan and
// server/domain/task-plan.

const DAY_MS = 86_400_000;
const MAX_STEPS = 10;

/** The Europe/Zagreb calendar day of an instant. */
function zagrebDay(at: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Zagreb",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(at);
}

function dayNumber(day: string): number {
  return Date.parse(`${day}T00:00:00Z`) / DAY_MS;
}

function dayOf(number: number): string {
  return new Date(number * DAY_MS).toISOString().slice(0, 10);
}

function enrolled(state: State, accountId: string, assignmentId: string) {
  const assignment = state.assignments.find((a) => a.id === assignmentId);
  const course = state.courses.find((c) => c.id === assignment?.courseId);
  return assignment !== undefined && course?.studentIds.includes(accountId) === true
    ? assignment
    : null;
}

const keyOf = (accountId: string, assignmentId: string) => `${accountId}:${assignmentId}`;

export const TASK_PLAN_HANDLERS: Handlers = {
  "student.assignment-plan.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    if (enrolled(state, account.id, params.assignmentId) === null) return { error: "not_found" };
    const kept = state.taskPlans.get(keyOf(account.id, params.assignmentId));
    return { status: 200, body: kept ?? { steps: [], stateVersion: "0" } };
  },

  "student.assignment-plan.put": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (enrolled(state, account.id, params.assignmentId) === null) return { error: "not_found" };
    const key = keyOf(account.id, params.assignmentId);
    const version = state.taskPlans.get(key)?.stateVersion ?? "0";
    if (body.expectedStateVersion !== version) return { error: "conflict" };
    const ids = new Set(body.steps.map((step) => step.id));
    if (ids.size !== body.steps.length) return { error: "invalid_input" };
    const kept = { steps: body.steps, stateVersion: String(BigInt(version) + 1n) };
    state.taskPlans.set(key, kept);
    return { status: 200, body: kept };
  },

  "student.assignment-plan-suggestion.get": ({ state, account, params, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = enrolled(state, account.id, params.assignmentId);
    if (assignment === null) return { error: "not_found" };
    const { wordMin, wordMax, dueAt } = assignment.content;
    const today = zagrebDay(now);
    const deadlineDay = zagrebDay(new Date(dueAt));
    const goal = query.wordGoal === undefined ? (wordMin ?? wordMax) : Number(query.wordGoal);
    if (goal === null) return { status: 200, body: { status: "no_goal", today, deadlineDay } };
    const span = dayNumber(deadlineDay) - dayNumber(today);
    if (span < 0) return { status: 200, body: { status: "deadline_passed", today, deadlineDay } };
    const count = Math.min(span + 1, MAX_STEPS, goal);
    const steps = Array.from({ length: count }, (_, i) => {
      const k = i + 1;
      const back = count === 1 ? 0 : Math.round(((count - k) * span) / (count - 1));
      return { day: dayOf(dayNumber(deadlineDay) - back), words: Math.ceil((goal * k) / count) };
    });
    return { status: 200, body: { status: "planned", wordGoal: goal, today, deadlineDay, steps } };
  },
};
