// NF-N-SKUPNO-SRV (Ductus#2064): the teacher of an assignment acts on several students or works
// of it in one request, in the dev fake server: extends the deadline for some students, returns
// some submitted works for revision, publishes the own draft comments on some works. As on the
// server: one item per id in request order, a work or student outside the teacher's reach refuses
// the whole request (404) and nothing is written, a repeated id is 422, the same requestKey with
// the same body answers the same items without writing again and with another body is 409.
import { randomUUID } from "node:crypto";

import { publishDraftsOf } from "./comments-routes.ts";
import type { Handlers } from "./server.ts";
import { type Account, type State, teachesCourse, visibleStudents } from "./state.ts";
import { submissionChanged } from "./work-rubric-routes.ts";

type Answer = { readonly fingerprint: string; readonly items: unknown[] };
const ANSWERS = new WeakMap<State, Map<string, Answer>>();

function answeredBefore(state: State, accountId: string, requestKey: string, body: unknown) {
  let all = ANSWERS.get(state);
  if (all === undefined) ANSWERS.set(state, (all = new Map()));
  const key = `${accountId}:${requestKey.toLowerCase()}`;
  const fingerprint = JSON.stringify(body);
  return {
    stored: all.get(key),
    fingerprint,
    remember: (items: unknown[]) => all.set(key, { fingerprint, items }),
  };
}

function taught(state: State, account: Account | null, assignmentId: string) {
  const assignment = state.assignments.find((a) => a.id === assignmentId.toLowerCase());
  const course = state.courses.find((c) => c.id === assignment?.courseId);
  return assignment !== undefined &&
    course !== undefined &&
    account !== null &&
    teachesCourse(course, account)
    ? { assignment, course }
    : null;
}

/** The works of the assignment the teacher reaches, in the order of the ids; null if any is not. */
function worksOf(state: State, account: Account, assignmentId: string, documentIds: string[]) {
  const course = taught(state, account, assignmentId)?.course;
  if (course === undefined) return null;
  const reach = visibleStudents(course, account);
  const works = documentIds.map((id) =>
    state.works.find(
      (w) =>
        w.documentId === id &&
        w.assignmentId === assignmentId.toLowerCase() &&
        reach.includes(w.studentId),
    ),
  );
  return works.every((w) => w !== undefined)
    ? (works as NonNullable<(typeof works)[number]>[])
    : null;
}

export const TEACHER_BULK_HANDLERS: Handlers = {
  "teacher.deadline-extension-some.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const found = taught(state, account, params.assignmentId);
    if (found === null) return { error: "not_found" };
    const { assignment, course } = found;
    const studentIds = body.studentIds.map((id) => id.toLowerCase());
    const reach = visibleStudents(course, account);
    if (studentIds.some((id) => !reach.includes(id))) return { error: "not_found" };
    if (new Set(studentIds).size !== studentIds.length) return { error: "invalid_input" };
    const again = answeredBefore(state, account.id, body.requestKey, body);
    if (again.stored !== undefined) {
      return again.stored.fingerprint === again.fingerprint
        ? { status: 200, body: { items: again.stored.items as never } }
        : { error: "conflict" };
    }
    const items = studentIds.map((studentId) => {
      const previousDueAt = state.deadlineExtensions.reduce((dueAt, extension) => {
        if (extension.assignmentId !== assignment.id) return dueAt;
        if (extension.studentId !== null && extension.studentId !== studentId) return dueAt;
        return extension.dueAt > dueAt ? extension.dueAt : dueAt;
      }, new Date(assignment.content.dueAt).toISOString());
      if (body.dueAt <= previousDueAt) {
        return { studentId, outcome: "skipped" as const, reason: "not_later" as const };
      }
      const extension = {
        id: randomUUID(),
        scope: "one" as const,
        studentId,
        previousDueAt,
        dueAt: body.dueAt,
        reasonId: body.reasonId,
        createdBy: account.id,
        createdAt: now.toISOString(),
      };
      state.deadlineExtensions.push({ assignmentId: assignment.id, ...extension });
      return {
        studentId,
        outcome: "extended" as const,
        extension,
        existingSubmissionsUnchanged: false,
      };
    });
    again.remember(items);
    return { status: 200, body: { items } };
  },
  "teacher.assignment-submission-ids.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    if (new Set(body.documentIds).size !== body.documentIds.length)
      return { error: "invalid_input" };
    const works = worksOf(state, account, params.assignmentId, body.documentIds);
    if (works === null) return { error: "not_found" };
    if (works.some((w) => w.state === "submitted" && !w.submissionReceipt)) {
      return { error: "conflict" };
    }
    const items = works.map(({ documentId, state: phase, submissionReceipt }) => {
      if (phase !== "submitted" || !submissionReceipt) {
        return { documentId, submissionId: null, revision: null };
      }
      const { submissionId, revision } = submissionReceipt.payload;
      return { documentId, submissionId, revision };
    });
    return { status: 200, body: { items } };
  },
  "teacher.returns-for-revision.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const works = worksOf(state, account, params.assignmentId, body.documentIds);
    if (works === null) return { error: "not_found" };
    if (new Set(body.documentIds).size !== body.documentIds.length || body.comment.trim() === "") {
      return { error: "invalid_input" };
    }
    const expected = body.expectedSubmissionIds;
    if (expected !== undefined && expected.length !== works.length)
      return { error: "invalid_input" };
    const again = answeredBefore(state, account.id, body.requestKey, [
      params.assignmentId.toLowerCase(),
      body.documentIds,
      body.comment,
      body.revisionDueAt ?? null,
      expected ?? null,
    ]);
    if (again.stored !== undefined) {
      return again.stored.fingerprint === again.fingerprint
        ? { status: 200, body: { items: again.stored.items as never } }
        : { error: "conflict" };
    }
    // A replay reads its first result. For a fresh action check every target before mutating any work.
    if (
      expected !== undefined &&
      works.some((work, i) => {
        const current =
          work.state === "submitted" ? work.submissionReceipt?.payload.submissionId : null;
        return current !== expected[i];
      })
    )
      return { error: "conflict" };
    const items = works.map((work) => {
      if (work.state !== "submitted") {
        return {
          documentId: work.documentId,
          outcome: "skipped" as const,
          reason: "not_submitted" as const,
        };
      }
      const returnedAt = new Date().toISOString();
      const record = {
        id: randomUUID(),
        documentId: work.documentId,
        round: state.workReturns.filter((e) => e.documentId === work.documentId).length + 1,
        comment: body.comment,
        revisionDueAt:
          body.revisionDueAt === undefined ? null : new Date(body.revisionDueAt).toISOString(),
        returnedAt,
        submittedAt: work.submittedAt ?? returnedAt,
      };
      state.workReturns.push(record);
      work.state = "in_progress";
      work.submittedAt = null;
      work.submissionReceipt = null;
      return {
        documentId: work.documentId,
        outcome: "returned" as const,
        return: {
          id: record.id,
          state: "returned_for_revision" as const,
          round: record.round,
          comment: record.comment,
          revisionDueAt: record.revisionDueAt,
          returnedAt,
        },
      };
    });
    again.remember(items);
    return { status: 200, body: { items } };
  },
  "teacher.comments-publish.post": ({ state, account, params, body }) => {
    if (account === null) return { error: "unauthorized" };
    const works = worksOf(state, account, params.assignmentId, body.documentIds);
    if (works === null) return { error: "not_found" };
    const expected = body.expectedSubmissionIds;
    if (
      new Set(body.documentIds).size !== body.documentIds.length ||
      (expected !== undefined && expected.length !== body.documentIds.length)
    ) {
      return { error: "invalid_input" };
    }
    const again = answeredBefore(state, account.id, body.requestKey, body);
    if (again.stored !== undefined) {
      return again.stored.fingerprint === again.fingerprint
        ? { status: 200, body: { items: again.stored.items as never } }
        : { error: "conflict" };
    }
    if (body.documentIds.some((id, at) => submissionChanged(state, id, expected?.[at]))) {
      return { error: "conflict" };
    }
    const items = works.map((work) => {
      const published = publishDraftsOf(state, account.id, work.documentId);
      return published === 0
        ? { documentId: work.documentId, outcome: "skipped" as const, reason: "no_drafts" as const }
        : { documentId: work.documentId, outcome: "published" as const, published };
    });
    again.remember(items);
    return { status: 200, body: { items } };
  },
};
