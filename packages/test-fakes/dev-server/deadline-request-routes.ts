// NF-S-PRODULJ-SRV: a student's request for a longer deadline or a late submission, in the dev
// fake server. A student of the assignment's course asks, reads and withdraws the own requests
// (at most one pending per kind); the teacher of the course reads them and approves or declines
// one. An approval records the extension or the exception in the fake's own lists, as the teacher's
// manual commands do; a decline changes nothing else. Anyone else reads 404.
import { randomUUID } from "node:crypto";

import type { Operations } from "../../contracts/index.ts";

import type { Handlers } from "./server.ts";
import { type Account, teachesCourse, type State } from "./state.ts";
import { studentAssignments } from "./student-routes.ts";

type TeacherRequest =
  Operations["teacher.deadline-requests.get"]["success"]["body"]["requests"][number];
type Stored = TeacherRequest & { assignmentId: string };

const REQUESTS = new WeakMap<State, Stored[]>();

function requestsOf(state: State): Stored[] {
  let list = REQUESTS.get(state);
  if (list === undefined) {
    list = [];
    REQUESTS.set(state, list);
  }
  return list;
}

/** A pending request of a student, for a scenario that needs one. */
export function seedDeadlineRequest(
  state: State,
  request: {
    id: string;
    assignmentId: string;
    studentId: string;
    kind: Stored["kind"];
    proposedAt: string;
  },
): void {
  requestsOf(state).push({
    ...request,
    reason: "Izmišljeni razlog.",
    state: "pending",
    response: null,
    decidedBy: null,
    createdAt: "2026-12-10T09:00:00.000Z",
    decidedAt: null,
    recordId: null,
  });
}

function own(stored: Stored) {
  const { id, kind, proposedAt, reason, state, response, createdAt, decidedAt } = stored;
  return { id, kind, proposedAt, reason, state, response, createdAt, decidedAt };
}
function teacherView({ assignmentId: _, ...request }: Stored): TeacherRequest {
  return request;
}

function studied(state: State, account: Account | null, id: string) {
  if (account === null) return undefined;
  return studentAssignments(state, account).find((a) => a.id === id.toLowerCase());
}

function taught(state: State, account: Account | null, id: string) {
  const assignment = state.assignments.find((a) => a.id === id.toLowerCase());
  const course = state.courses.find((c) => c.id === assignment?.courseId);
  return assignment !== undefined &&
    course !== undefined &&
    account !== null &&
    teachesCourse(course, account)
    ? assignment
    : undefined;
}

/** The deadline that holds for a student: the assignment's, or the latest extension of it. */
function dueFor(state: State, assignmentId: string, dueAt: string, studentId: string): string {
  return state.deadlineExtensions
    .filter(
      (e) => e.assignmentId === assignmentId && (e.studentId === null || e.studentId === studentId),
    )
    .reduce((latest, e) => (e.dueAt > latest ? e.dueAt : latest), new Date(dueAt).toISOString());
}

export const DEADLINE_REQUEST_HANDLERS: Handlers = {
  "student.deadline-requests.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = studied(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const requests = requestsOf(state)
      .filter((r) => r.assignmentId === assignment.id && r.studentId === account.id)
      .map(own);
    return { status: 200, body: { requests } };
  },
  "student.deadline-request.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = studied(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const reason = body.reason.trim();
    const floor = dueFor(state, assignment.id, assignment.content.dueAt, account.id);
    if (reason.length === 0 || body.proposedAt <= now.toISOString() || body.proposedAt <= floor) {
      return { error: "invalid_input" };
    }
    const list = requestsOf(state);
    if (
      list.some(
        (r) =>
          r.assignmentId === assignment.id &&
          r.studentId === account.id &&
          r.kind === body.kind &&
          r.state === "pending",
      )
    ) {
      return { error: "conflict" };
    }
    const stored: Stored = {
      id: randomUUID(),
      assignmentId: assignment.id,
      studentId: account.id,
      kind: body.kind,
      proposedAt: body.proposedAt,
      reason,
      state: "pending",
      response: null,
      decidedBy: null,
      createdAt: now.toISOString(),
      decidedAt: null,
      recordId: null,
    };
    list.push(stored);
    return { status: 201, body: { request: own(stored) } };
  },
  "student.deadline-request.delete": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = studied(state, account, params.assignmentId);
    const stored = requestsOf(state).find(
      (r) =>
        r.assignmentId === assignment?.id &&
        r.studentId === account.id &&
        r.id === params.requestId.toLowerCase(),
    );
    if (stored === undefined) return { error: "not_found" };
    if (stored.state !== "pending") return { error: "conflict" };
    stored.state = "withdrawn";
    stored.decidedAt = now.toISOString();
    return { status: 200, body: { request: own(stored) } };
  },
  "teacher.deadline-requests.get": ({ state, account, params }) => {
    const assignment = taught(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const requests = requestsOf(state)
      .filter((r) => r.assignmentId === assignment.id)
      .map(teacherView);
    return { status: 200, body: { requests } };
  },
  "teacher.deadline-request-decision.post": ({ state, account, params, body, now }) => {
    const assignment = taught(state, account, params.assignmentId);
    const stored = requestsOf(state).find(
      (r) => r.assignmentId === assignment?.id && r.id === params.requestId.toLowerCase(),
    );
    if (assignment === undefined || account === null || stored === undefined) {
      return { error: "not_found" };
    }
    if (stored.state !== "pending") return { error: "conflict" };
    const at = now.toISOString();
    let recordId: string | null = null;
    if (body.decision === "approve") {
      const previousDueAt = dueFor(
        state,
        assignment.id,
        assignment.content.dueAt,
        stored.studentId,
      );
      if (stored.proposedAt <= previousDueAt) return { error: "invalid_input" };
      recordId = randomUUID();
      if (stored.kind === "extension") {
        state.deadlineExtensions.push({
          assignmentId: assignment.id,
          id: recordId,
          scope: "one",
          studentId: stored.studentId,
          previousDueAt,
          dueAt: stored.proposedAt,
          reasonId: body.reasonId,
          createdBy: account.id,
          createdAt: at,
        });
      } else {
        state.lateExceptions.push({
          assignmentId: assignment.id,
          id: recordId,
          studentId: stored.studentId,
          untilAt: stored.proposedAt,
          reasonId: body.reasonId,
          createdBy: account.id,
          createdAt: at,
        });
      }
    }
    stored.state = body.decision === "approve" ? "approved" : "declined";
    stored.response = body.response?.trim() ?? null;
    stored.decidedBy = account.id;
    stored.decidedAt = at;
    stored.recordId = recordId;
    return { status: 200, body: { request: teacherView(stored) } };
  },
};
