// NF-N-PRIGOVOR-SRV: the student's objection to a published assessment of an own graded work and
// the teacher's one answer, in the dev fake server. Only the student owner objects, only to the
// latest publication (another is 409 conflict) and only within the period (8 Europe/Zagreb
// calendar days after the publication here, the local time of day kept; after it 409 not_open);
// one open objection per work (409), at most 20 per work (422), a criterion of the publication
// (422). Only a teacher of the work lists and answers once (409 the second time); a correction
// names a later publication of the same work (422 otherwise). The teachers of the work are told of
// a new objection and the student of the answer, each listed only while the relation to the work
// lasts; an administrator reads only the trail. Everyone else reads 404. The real rules are in
// migration 20261223210000.
import { randomUUID } from "node:crypto";

import { shiftZagrebDays } from "./assignment-copy-routes.ts";
import { addNotificationOwnerCheck, stateOf } from "./notification-archive-routes.ts";
import type { Handlers } from "./server.ts";
import { courseOfWork, courseTeachers, type State } from "./state.ts";
import { taughtWork } from "./teacher-routes.ts";
import { assessmentPublicationsOf } from "./work-rubric-routes.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const PERIOD_DAYS = 8;
const PER_WORK = 20;
const PAGE = 50;
const BIDI = /[\u202A-\u202E\u2066-\u2069]/u;

type Objection = {
  id: string;
  documentId: string;
  assignmentId: string;
  studentId: string;
  publicationId: string;
  criterionId: string | null;
  nodeId: string | null;
  text: string;
  state: "received" | "answered" | "corrected";
  answer: string | null;
  answeredBy: string | null;
  correctedPublicationId: string | null;
  createdAt: string;
  answeredAt: string | null;
};
type Notice = {
  id: string;
  recipientId: string;
  objectionId: string;
  assignmentId: string;
  documentId: string;
  event: "filed" | "answered";
  createdAt: string;
  readAt: string | null;
};
type TrailEvent = {
  id: string;
  objectionId: string;
  assignmentId: string;
  action: "filed" | "answered" | "corrected";
  occurredAt: string;
};

// Keyed by the assignments array, which a reset of the state replaces.
const objections = new WeakMap<object, Objection[]>();
const notices = new WeakMap<object, Notice[]>();
const trails = new WeakMap<object, TrailEvent[]>();
const listOf = <T>(map: WeakMap<object, T[]>, state: State): T[] => {
  let list = map.get(state.assignments);
  if (list === undefined) {
    list = [];
    map.set(state.assignments, list);
  }
  return list;
};

/**
 * The end of the period for an objection to a publication: `PERIOD_DAYS` calendar days of
 * Europe/Zagreb later, the local time of day kept, as collaboration.assessment_objection_until does.
 */
export function assessmentObjectionUntil(publishedAt: string): number {
  return shiftZagrebDays(Date.parse(publishedAt), PERIOD_DAYS);
}

const ownNotice = (state: State, accountId: string, id: string): Notice | undefined =>
  listOf(notices, state).find((n) => n.id === id && n.recipientId === accountId);
// The recipient may archive, snooze and restore the notice (notifications.*.post).
addNotificationOwnerCheck((state, accountId, id) => ownNotice(state, accountId, id) !== undefined);

/**
 * notifications.read.post for a notice of this kind: true when it is the caller's own (marked
 * read once, the first time kept), false when it is not one of them.
 */
export function readAssessmentObjectionNotice(
  state: State,
  accountId: string,
  id: string,
  now: Date,
): boolean {
  const notice = ownNotice(state, accountId, id);
  if (notice === undefined) return false;
  notice.readAt ??= now.toISOString();
  return true;
}

/** For the dev fake's scenarios: a received objection of a work against its latest publication. */
export function seedAssessmentObjection(state: State, documentId: string, id: string): void {
  const work = state.works.find((w) => w.documentId === documentId);
  const latest = assessmentPublicationsOf(state, documentId).at(-1);
  if (work === undefined || latest === undefined) throw new Error("no published work to object to");
  record(state, {
    id,
    documentId,
    assignmentId: work.assignmentId,
    studentId: work.studentId,
    publicationId: latest.id,
    criterionId: null,
    nodeId: null,
    text: "Zamišljeni prigovor.",
    state: "received",
    answer: null,
    answeredBy: null,
    correctedPublicationId: null,
    createdAt: new Date().toISOString(),
    answeredAt: null,
  });
}

function record(state: State, objection: Objection): void {
  listOf(objections, state).push(objection);
  listOf(trails, state).push({
    id: randomUUID(),
    objectionId: objection.id,
    assignmentId: objection.assignmentId,
    action: "filed",
    occurredAt: objection.createdAt,
  });
  const work = state.works.find((w) => w.documentId === objection.documentId);
  const course = work === undefined ? undefined : courseOfWork(state, work);
  for (const teacherId of new Set(course === undefined ? [] : courseTeachers(course))) {
    // Only a teacher of this work: a teacher of another seminar group of the course is not told.
    if (teacherId === objection.studentId || !teachesObjection(state, teacherId, objection)) {
      continue;
    }
    listOf(notices, state).push({
      id: randomUUID(),
      recipientId: teacherId,
      objectionId: objection.id,
      assignmentId: objection.assignmentId,
      documentId: objection.documentId,
      event: "filed",
      createdAt: objection.createdAt,
      readAt: null,
    });
  }
}

/** Whether the account is, now, a teacher of the objection's work. */
function teachesObjection(state: State, accountId: string, objection: Objection): boolean {
  const account = state.accounts.find(({ id }) => id === accountId) ?? null;
  return taughtWork(state, account, objection.documentId);
}

/**
 * Whether the recipient still has the relation the notice was sent under, as the list RPC checks it
 * when it is read: the student owner of the work for an answer, a teacher of it for a new objection.
 */
function noticeStillFor(state: State, notice: Notice): boolean {
  const objection = listOf(objections, state).find(({ id }) => id === notice.objectionId);
  if (objection === undefined) return false;
  return notice.event === "answered"
    ? notice.recipientId === objection.studentId &&
        ownedWork(state, notice.recipientId, objection.documentId) !== undefined
    : teachesObjection(state, notice.recipientId, objection);
}

const isText = (value: string): boolean =>
  value === value.normalize("NFC") &&
  /\S/u.test(value) &&
  [...value].length <= 2000 &&
  !/\p{Cc}/u.test(value.replace(/[\n\t]/gu, "")) &&
  !BIDI.test(value);

/** The own graded work with a published assessment, or undefined (404). */
function ownedWork(state: State, accountId: string, documentId: string) {
  const work = state.works.find((w) => w.documentId === documentId);
  const assignment = state.assignments.find(({ id }) => id === work?.assignmentId);
  const course = work === undefined ? undefined : courseOfWork(state, work);
  return work?.studentId !== accountId ||
    assignment === undefined ||
    assignment.content.isPractice === true ||
    course?.studentIds.includes(accountId) !== true
    ? undefined
    : work;
}

const own = (o: Objection) => ({
  id: o.id,
  publicationId: o.publicationId,
  criterionId: o.criterionId,
  nodeId: o.nodeId,
  text: o.text,
  state: o.state,
  answer: o.answer,
  correctedPublicationId: o.correctedPublicationId,
  createdAt: o.createdAt,
  answeredAt: o.answeredAt,
});
const forTeacher = (o: Objection) => ({
  ...own(o),
  documentId: o.documentId,
  studentId: o.studentId,
  answeredBy: o.answeredBy,
});

/**
 * Newest first, a page of 50 of the rows `keep` accepts after the cursor; undefined: the cursor is
 * not in the list. The cursor is found among all rows, as the RPC finds it among the caller's own.
 */
function pageOf<T extends { id: string }>(
  sorted: readonly T[],
  before: string | undefined,
  keep: (row: T) => boolean = () => true,
) {
  let rest = sorted;
  if (before !== undefined) {
    const at = sorted.findIndex((row) => row.id === before.toLowerCase());
    if (at < 0) return undefined;
    rest = sorted.slice(at + 1);
  }
  rest = rest.filter(keep);
  const page = rest.slice(0, PAGE);
  return { page, nextBefore: rest.length > PAGE ? (page.at(-1)?.id ?? null) : null };
}

export const ASSESSMENT_OBJECTION_HANDLERS: Handlers = {
  "student.assessment-objections.get": ({ state, account, params, now }) => {
    if (account === null) return { error: "unauthorized" };
    if (ownedWork(state, account.id, params.documentId) === undefined) {
      return { error: "not_found" };
    }
    const latest = assessmentPublicationsOf(state, params.documentId).at(-1);
    const until = latest === undefined ? undefined : assessmentObjectionUntil(latest.publishedAt);
    return {
      status: 200,
      body: {
        window:
          latest === undefined || until === undefined
            ? null
            : {
                publicationId: latest.id,
                openUntil: new Date(until).toISOString(),
                open: now.getTime() <= until,
              },
        objections: listOf(objections, state)
          .filter((o) => o.documentId === params.documentId && o.studentId === account.id)
          .map(own),
      },
    };
  },
  "student.assessment-objection.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = ownedWork(state, account.id, params.documentId);
    const latest = assessmentPublicationsOf(state, params.documentId).at(-1);
    if (work === undefined || latest === undefined) return { error: "not_found" };
    const criterionId = body.criterionId ?? null;
    if (!isText(body.text)) return { error: "invalid_input" };
    if (latest.id !== body.publicationId.toLowerCase()) return { error: "conflict" };
    if (now.getTime() > assessmentObjectionUntil(latest.publishedAt)) return { error: "not_open" };
    if (
      criterionId !== null &&
      !latest.selectedLevels.some((level) => level.criterionId === criterionId)
    ) {
      return { error: "invalid_input" };
    }
    const ofWork = listOf(objections, state).filter((o) => o.documentId === params.documentId);
    if (ofWork.some((o) => o.state === "received")) return { error: "conflict" };
    if (ofWork.length >= PER_WORK) return { error: "invalid_input" };
    const objection: Objection = {
      id: randomUUID(),
      documentId: params.documentId,
      assignmentId: work.assignmentId,
      studentId: account.id,
      publicationId: latest.id,
      criterionId,
      nodeId: body.nodeId === undefined || body.nodeId === null ? null : body.nodeId.toLowerCase(),
      text: body.text,
      state: "received",
      answer: null,
      answeredBy: null,
      correctedPublicationId: null,
      createdAt: now.toISOString(),
      answeredAt: null,
    };
    record(state, objection);
    return { status: 201, body: { objection: own(objection) } };
  },
  "teacher.assessment-objections.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignmentId = params.assignmentId.toLowerCase();
    const taughtHere = state.works.some(
      (w) => w.assignmentId === assignmentId && taughtWork(state, account, w.documentId),
    );
    if (!UUID.test(assignmentId) || !taughtHere) return { error: "not_found" };
    return {
      status: 200,
      body: {
        objections: listOf(objections, state)
          .filter(
            (o) => o.assignmentId === assignmentId && taughtWork(state, account, o.documentId),
          )
          .map(forTeacher),
      },
    };
  },
  "teacher.assessment-objection-answer.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const objection = listOf(objections, state).find(
      (o) =>
        o.id === params.objectionId.toLowerCase() &&
        o.assignmentId === params.assignmentId.toLowerCase(),
    );
    if (objection === undefined || !taughtWork(state, account, objection.documentId)) {
      return { error: "not_found" };
    }
    if (!isText(body.text)) return { error: "invalid_input" };
    let corrected: string | null = null;
    if (body.outcome === "corrected") {
      corrected = body.correctedPublicationId.toLowerCase();
      const chain = assessmentPublicationsOf(state, objection.documentId);
      const objected = chain.findIndex((p) => p.id === objection.publicationId);
      const later = chain.findIndex((p) => p.id === corrected);
      if (objected < 0 || later <= objected) return { error: "invalid_input" };
    }
    if (objection.state !== "received") return { error: "conflict" };
    Object.assign(objection, {
      state: body.outcome,
      answer: body.text,
      answeredBy: account.id,
      correctedPublicationId: corrected,
      answeredAt: now.toISOString(),
    });
    listOf(trails, state).push({
      id: randomUUID(),
      objectionId: objection.id,
      assignmentId: objection.assignmentId,
      action: body.outcome,
      occurredAt: now.toISOString(),
    });
    listOf(notices, state).push({
      id: randomUUID(),
      recipientId: objection.studentId,
      objectionId: objection.id,
      assignmentId: objection.assignmentId,
      documentId: objection.documentId,
      event: "answered",
      createdAt: now.toISOString(),
      readAt: null,
    });
    return { status: 200, body: { objection: forTeacher(objection) } };
  },
  "notifications.assessment-objections.list.get": ({ state, account, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    const mine = listOf(notices, state)
      .filter((n) => n.recipientId === account.id)
      .reverse();
    const found = pageOf(mine, query.before, (n) => noticeStillFor(state, n));
    if (found === undefined) return { error: "not_found" };
    return {
      status: 200,
      body: {
        notifications: found.page.map((n) => ({
          id: n.id,
          kind: "assessment_objection" as const,
          objectionId: n.objectionId,
          assignmentId: n.assignmentId,
          documentId: n.documentId,
          event: n.event,
          createdAt: n.createdAt,
          readAt: n.readAt,
          ...stateOf(state, n.id, now),
        })),
        nextBefore: found.nextBefore,
      },
    };
  },
  "institution.assessment-objection-trail.get": ({ state, account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("institution_admin")) return { error: "forbidden" };
    const found = pageOf([...listOf(trails, state)].reverse(), query.before);
    if (found === undefined) return { error: "not_found" };
    return {
      status: 200,
      body: { events: found.page.map((e) => ({ ...e })), nextBefore: found.nextBefore },
    };
  },
};
