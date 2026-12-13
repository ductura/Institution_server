// NF-S-PRODULJ-OBAV: notifications.deadline-requests.list.get in the dev fake. A teacher is told
// of a new request (deadline_request_new), a student of the decision on their own
// (deadline_request_decided); the list is the caller's own, newest first, with a cursor. The fake
// does not derive the notices from its requests: a scenario or a test seeds them with
// seedDeadlineRequestNotice, so the list is empty until then. Only the recipient reads one (404
// for anybody else, as for an unknown id), and reading it keeps the first read time.
import { randomUUID } from "node:crypto";

import { addNotificationOwnerCheck, stateOf } from "./notification-archive-routes.ts";
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";

const PAGE = 50;

export type DeadlineRequestNotice = {
  id: string;
  recipientId: string;
  kind: "deadline_request_new" | "deadline_request_decided";
  targetId: string;
  requestId: string;
  requestKind: "extension" | "late_exception";
  state: "pending" | "approved" | "declined" | "withdrawn";
  proposedAt: string;
  studentId: string;
  createdAt: string;
  readAt: string | null;
};

// Keyed by the assignments array, which a reset of the state replaces.
const notices = new WeakMap<object, DeadlineRequestNotice[]>();
const noticesOf = (state: State): DeadlineRequestNotice[] => {
  let list = notices.get(state.assignments);
  if (list === undefined) {
    list = [];
    notices.set(state.assignments, list);
  }
  return list;
};

/** For tests and scenarios: a notice of a request for its recipient (invented data only). */
export function seedDeadlineRequestNotice(
  state: State,
  notice: Omit<DeadlineRequestNotice, "id" | "readAt"> & { id?: string },
): DeadlineRequestNotice {
  const stored: DeadlineRequestNotice = { ...notice, id: notice.id ?? randomUUID(), readAt: null };
  noticesOf(state).push(stored);
  return stored;
}

const ownNotice = (
  state: State,
  accountId: string,
  id: string,
): DeadlineRequestNotice | undefined =>
  noticesOf(state).find((n) => n.id === id && n.recipientId === accountId);
addNotificationOwnerCheck((state, accountId, id) => ownNotice(state, accountId, id) !== undefined);

/** notifications.read.post for a notice of this kind: true when it is the caller's own. */
export function readDeadlineRequestNotice(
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

export const DEADLINE_REQUEST_NOTIFICATION_HANDLERS: Handlers = {
  "notifications.deadline-requests.list.get": ({ state, account, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    const mine = noticesOf(state)
      .filter((n) => n.recipientId === account.id)
      .reverse();
    let rest = mine;
    if (query.before !== undefined) {
      const index = mine.findIndex((n) => n.id === query.before?.toLowerCase());
      if (index < 0) return { error: "not_found" };
      rest = mine.slice(index + 1);
    }
    const page = rest.slice(0, PAGE);
    return {
      status: 200,
      body: {
        notifications: page.map((n) => ({
          id: n.id,
          kind: n.kind,
          targetId: n.targetId,
          requestId: n.requestId,
          requestKind: n.requestKind,
          state: n.state,
          proposedAt: n.proposedAt,
          studentId: n.studentId,
          createdAt: n.createdAt,
          readAt: n.readAt,
          ...stateOf(state, n.id, now),
        })),
        nextBefore: rest.length > PAGE ? (page.at(-1)?.id ?? null) : null,
      },
    };
  },
};
