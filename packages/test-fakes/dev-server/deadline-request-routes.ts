// NF-S-PRODULJ-SRV: a student's request for a longer deadline or a late submission, in the dev
// fake server. A student of the assignment's course asks, reads and withdraws the own requests
// (at most one pending of either kind, as the extension requests below); the teacher of the course reads them and approves or declines
// one. An approval records the extension or the exception in the fake's own lists, as the teacher's
// manual commands do; a decline changes nothing else. Anyone else reads 404.
import { randomUUID } from "node:crypto";

import type { Operations } from "../../contracts/index.ts";

import type { Handlers } from "./server.ts";
import { type Account, teachesCourse, type State } from "./state.ts";
import { studentAssignments } from "./student-routes.ts";

type TeacherRequest =
  Operations["teacher.deadline-requests.get"]["success"]["body"]["requests"][number];
/** STU-PRODUZENJE-ZAHTJEV: the student's reason of N-13, on requests made through extension-requests. */
type ReasonId = Operations["student.extension-request.post"]["body"]["reasonId"];
type Stored = TeacherRequest & { assignmentId: string; reasonId?: ReasonId; requestKey?: string };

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
    reason: "Razlog.",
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
function teacherView({ assignmentId: _, reasonId: _reasonId, ...request }: Stored): TeacherRequest {
  return request;
}
function ownExtension(stored: Stored) {
  const { id, proposedAt, reason, state, response, createdAt, decidedAt } = stored;
  return {
    id,
    reasonId: stored.reasonId ?? null,
    note: reason,
    proposedAt,
    state,
    response,
    createdAt,
    decidedAt,
  };
}
function teacherExtension(stored: Stored) {
  const { studentId, decidedBy, recordId, kind } = stored;
  return {
    ...ownExtension(stored),
    studentId,
    decidedBy,
    extensionId: kind === "extension" ? recordId : null,
  };
}
// ARH-E1b: the kind and the exception only for a client that asked for them.
const ownExtensionV2 = (stored: Stored) => ({ ...ownExtension(stored), kind: stored.kind });
const teacherExtensionV2 = (stored: Stored) => ({
  ...teacherExtension(stored),
  kind: stored.kind,
  exceptionId: stored.kind === "late_exception" ? stored.recordId : null,
});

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

/** Approves or declines a pending request; an approved extension is recorded as by hand. */
function decide(
  state: State,
  assignment: { id: string; content: { dueAt: string } },
  account: Account,
  stored: Stored,
  decision: { decision: "approve" | "decline"; reasonId?: ReasonId | undefined; response?: string },
  now: Date,
): "invalid_input" | undefined {
  const at = now.toISOString();
  let recordId: string | null = null;
  if (decision.decision === "approve") {
    const reasonId = decision.reasonId;
    if (reasonId === undefined) return "invalid_input";
    const previousDueAt = dueFor(state, assignment.id, assignment.content.dueAt, stored.studentId);
    if (stored.proposedAt <= previousDueAt) return "invalid_input";
    recordId = randomUUID();
    if (stored.kind === "extension") {
      state.deadlineExtensions.push({
        assignmentId: assignment.id,
        id: recordId,
        scope: "one",
        studentId: stored.studentId,
        previousDueAt,
        dueAt: stored.proposedAt,
        reasonId,
        createdBy: account.id,
        createdAt: at,
      });
    } else {
      state.lateExceptions.push({
        assignmentId: assignment.id,
        id: recordId,
        studentId: stored.studentId,
        untilAt: stored.proposedAt,
        reasonId,
        createdBy: account.id,
        createdAt: at,
      });
    }
  }
  stored.state = decision.decision === "approve" ? "approved" : "declined";
  stored.response = decision.response?.trim() ?? null;
  stored.decidedBy = account.id;
  stored.decidedAt = at;
  stored.recordId = recordId;
  return undefined;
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
          r.assignmentId === assignment.id && r.studentId === account.id && r.state === "pending",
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
    const refused = decide(state, assignment, account, stored, body, now);
    if (refused !== undefined) return { error: refused };
    return { status: 200, body: { request: teacherView(stored) } };
  },
  // STU-PRODUZENJE-ZAHTJEV, ARH-E1: the same requests of both kinds, with the reason of N-13 and a
  // note; an extension only while the deadline that holds lasts, at most one open request of either
  // kind; a repeated request key answers the same request.
  "student.extension-requests.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = studied(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const requests = requestsOf(state)
      .filter(
        (r) =>
          r.assignmentId === assignment.id && r.studentId === account.id && r.kind === "extension",
      )
      .map(ownExtension);
    return { status: 200, body: { requests } };
  },
  "student.extension-requests-second.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = studied(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const requests = requestsOf(state)
      .filter((r) => r.assignmentId === assignment.id && r.studentId === account.id)
      .map(ownExtensionV2);
    return { status: 200, body: { requests } };
  },
  "student.extension-request.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = studied(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const note = body.note.trim();
    if (note.length === 0) return { error: "invalid_input" };
    const kind = body.kind ?? "extension";
    const view = body.kind === undefined ? ownExtension : ownExtensionV2;
    const requestKey = body.requestKey?.toLowerCase();
    const list = requestsOf(state);
    const same = list.find(
      (r) =>
        requestKey !== undefined &&
        r.assignmentId === assignment.id &&
        r.studentId === account.id &&
        r.requestKey === requestKey,
    );
    if (same !== undefined) {
      const sameBody =
        same.kind === kind &&
        same.reasonId === body.reasonId &&
        same.reason === note &&
        new Date(same.proposedAt).getTime() === new Date(body.proposedAt).getTime();
      return sameBody ? { status: 201, body: { request: view(same) } } : { error: "conflict" };
    }
    const due = dueFor(state, assignment.id, assignment.content.dueAt, account.id);
    if (kind === "extension" && now.toISOString() > due) return { error: "not_open" };
    const floor = kind === "extension" || now.toISOString() < due ? due : now.toISOString();
    if (body.proposedAt <= floor) return { error: "invalid_input" };
    if (
      list.some(
        (r) =>
          r.assignmentId === assignment.id && r.studentId === account.id && r.state === "pending",
      )
    ) {
      return { error: "conflict" };
    }
    const stored: Stored = {
      id: randomUUID(),
      assignmentId: assignment.id,
      studentId: account.id,
      kind,
      proposedAt: body.proposedAt,
      reason: note,
      reasonId: body.reasonId,
      ...(requestKey === undefined ? {} : { requestKey }),
      state: "pending",
      response: null,
      decidedBy: null,
      createdAt: now.toISOString(),
      decidedAt: null,
      recordId: null,
    };
    list.push(stored);
    return { status: 201, body: { request: view(stored) } };
  },
  "student.extension-request.delete": ({ state, account, params, now }) => {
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
    return { status: 200, body: { request: ownExtensionV2(stored) } };
  },
  "teacher.extension-requests.get": ({ state, account, params }) => {
    const assignment = taught(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const requests = requestsOf(state)
      .filter((r) => r.assignmentId === assignment.id && r.kind === "extension")
      .map(teacherExtension);
    return { status: 200, body: { requests } };
  },
  "teacher.extension-requests-second.get": ({ state, account, params }) => {
    const assignment = taught(state, account, params.assignmentId);
    if (assignment === undefined) return { error: "not_found" };
    const requests = requestsOf(state)
      .filter((r) => r.assignmentId === assignment.id)
      .map(teacherExtensionV2);
    return { status: 200, body: { requests } };
  },
  "teacher.extension-request-decision.post": ({ state, account, params, body, now }) => {
    const assignment = taught(state, account, params.assignmentId);
    const stored = requestsOf(state).find(
      (r) =>
        r.assignmentId === assignment?.id &&
        r.id === params.requestId.toLowerCase() &&
        r.kind === (body.kind ?? "extension"),
    );
    if (assignment === undefined || account === null || stored === undefined) {
      return { error: "not_found" };
    }
    if (stored.state !== "pending") return { error: "conflict" };
    const refused = decide(
      state,
      assignment,
      account,
      stored,
      body.decision === "approve" ? { ...body, reasonId: body.reasonId ?? stored.reasonId } : body,
      now,
    );
    if (refused !== undefined) return { error: refused };
    const view = body.kind === undefined ? teacherExtension : teacherExtensionV2;
    return { status: 200, body: { request: view(stored) } };
  },
};
