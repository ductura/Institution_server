// OC-28 and OC-16: notifications.grades.list.get in the dev fake. The student is told once of the
// first published grade (grade_published) and once of every published change of the grade or its
// points (grade_changed), as the trigger of 20261231080000_grade_notifications.sql does. The notice
// names only the assignment and the work, never the grade, the points or the reason.
import { randomUUID } from "node:crypto";

import { addNotificationOwnerCheck, stateOf } from "./notification-archive-routes.ts";
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";

const PAGE = 50;

type GradeNotice = {
  id: string;
  recipientId: string;
  kind: "grade_published" | "grade_changed";
  targetId: string;
  documentId: string;
  createdAt: string;
  readAt: string | null;
};

// Keyed by the assignments array, which a reset of the state replaces.
const notices = new WeakMap<object, GradeNotice[]>();

/** Tells the student of the work that a grade was published or a published one changed. */
export function noteGrade(
  state: State,
  notice: Pick<GradeNotice, "recipientId" | "kind" | "targetId" | "documentId" | "createdAt">,
): void {
  const list = notices.get(state.assignments) ?? [];
  notices.set(state.assignments, [...list, { ...notice, id: randomUUID(), readAt: null }]);
}

const ownNotice = (state: State, accountId: string, id: string): GradeNotice | undefined =>
  notices.get(state.assignments)?.find((n) => n.id === id && n.recipientId === accountId);
addNotificationOwnerCheck((state, accountId, id) => ownNotice(state, accountId, id) !== undefined);

/** notifications.read.post for a notice of these kinds: true when it is the caller's own. */
export function readGradeNotice(state: State, accountId: string, id: string, now: Date): boolean {
  const notice = ownNotice(state, accountId, id);
  if (notice === undefined) return false;
  notice.readAt ??= now.toISOString();
  return true;
}

/** The caller is still a student of the course the assignment belongs to. */
function stillStudent(state: State, accountId: string, assignmentId: string): boolean {
  const courseId = state.assignments.find(({ id }) => id === assignmentId)?.courseId;
  return state.courses.find(({ id }) => id === courseId)?.studentIds.includes(accountId) === true;
}

export const GRADE_NOTIFICATION_HANDLERS: Handlers = {
  "notifications.grades.list.get": ({ state, account, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    const mine = (notices.get(state.assignments) ?? [])
      .filter((n) => n.recipientId === account.id)
      .reverse();
    let rest = mine;
    if (query.before !== undefined) {
      const index = mine.findIndex((n) => n.id === query.before?.toLowerCase());
      if (index < 0) return { error: "not_found" };
      rest = mine.slice(index + 1);
    }
    rest = rest.filter((n) => stillStudent(state, account.id, n.targetId));
    const page = rest.slice(0, PAGE);
    return {
      status: 200,
      body: {
        notifications: page.map(({ id, kind, targetId, documentId, createdAt, readAt }) => ({
          id,
          kind,
          targetId,
          documentId,
          createdAt,
          readAt,
          ...stateOf(state, id, now),
        })),
        nextBefore: rest.length > PAGE ? (page.at(-1)?.id ?? null) : null,
      },
    };
  },
};
