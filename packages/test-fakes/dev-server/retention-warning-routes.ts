// NF-S-ROK-BRISANJA-SRV: notifications.retention-warnings.list.get in the dev fake. As
// institution.list_retention_warning_notifications: the first page makes one notification per own
// work whose date of deletion (its last submission + the days a work is kept) is within 30 days
// and not yet passed, and the list leaves a row out once its work has no such date. The days are
// null by default, as the server's while the owner decision D-30 is open, so the list is empty
// until a test sets them with setRetentionDays. The fake keeps one submission per work
// (submissionReceipt), so a withdrawn submission is a work without one.
import { randomUUID } from "node:crypto";

import { addNotificationOwnerCheck, stateOf } from "./notification-archive-routes.ts";
import type { Handlers } from "./server.ts";
import type { State } from "./state.ts";

const PAGE = 50;
const DAY_MS = 86_400_000;
const WARN_DAYS = 30;

type Notice = {
  id: string;
  recipientId: string;
  assignmentId: string;
  createdAt: string;
  readAt: string | null;
};

// Keyed by the assignments array, which a reset of the state replaces.
const notices = new WeakMap<object, Notice[]>();
const days = new WeakMap<object, number | null>();
const noticesOf = (state: State): Notice[] => {
  let list = notices.get(state.assignments);
  if (list === undefined) {
    list = [];
    notices.set(state.assignments, list);
  }
  return list;
};

/** For tests and scenarios: the days a work is kept after its last submission (null: none). */
export function setRetentionDays(state: State, value: number | null): void {
  days.set(state.assignments, value);
}

/** The caller's own work of the assignment and its date of deletion, or undefined. */
function dated(state: State, accountId: string, assignmentId: string) {
  const kept = days.get(state.assignments) ?? null;
  if (kept === null) return undefined;
  const work = state.works.find(
    (w) => w.studentId === accountId && w.assignmentId === assignmentId,
  );
  const requestedAt = work?.submissionReceipt?.payload.requestedAt;
  if (work === undefined || requestedAt === undefined) return undefined;
  return { documentId: work.documentId, deletesAt: Date.parse(requestedAt) + kept * DAY_MS };
}

const ownNotice = (state: State, accountId: string, id: string): Notice | undefined =>
  noticesOf(state).find((n) => n.id === id && n.recipientId === accountId);
addNotificationOwnerCheck((state, accountId, id) => ownNotice(state, accountId, id) !== undefined);

/** notifications.read.post for a notice of this kind: true when it is the caller's own. */
export function readRetentionWarningNotice(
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

export const RETENTION_WARNING_HANDLERS: Handlers = {
  "notifications.retention-warnings.list.get": ({ state, account, query, now }) => {
    if (account === null) return { error: "unauthorized" };
    const list = noticesOf(state);
    const at = now.getTime();
    if (query.before === undefined) {
      for (const work of state.works.filter((w) => w.studentId === account.id)) {
        const date = dated(state, account.id, work.assignmentId);
        if (date === undefined || date.deletesAt <= at || date.deletesAt > at + WARN_DAYS * DAY_MS)
          continue;
        if (list.some((n) => n.recipientId === account.id && n.assignmentId === work.assignmentId))
          continue;
        list.push({
          id: randomUUID(),
          recipientId: account.id,
          assignmentId: work.assignmentId,
          createdAt: now.toISOString(),
          readAt: null,
        });
      }
    }
    const mine = list.filter((n) => n.recipientId === account.id).reverse();
    let rest = mine;
    if (query.before !== undefined) {
      const index = mine.findIndex((n) => n.id === query.before?.toLowerCase());
      if (index < 0) return { error: "not_found" };
      rest = mine.slice(index + 1);
    }
    const rows = rest.flatMap((n) => {
      const date = dated(state, account.id, n.assignmentId);
      return date === undefined || date.deletesAt <= at ? [] : [{ n, date }];
    });
    const page = rows.slice(0, PAGE);
    return {
      status: 200,
      body: {
        notifications: page.map(({ n, date }) => ({
          id: n.id,
          kind: "retention_warning" as const,
          targetId: n.assignmentId,
          documentId: date.documentId,
          deletesAt: new Date(date.deletesAt).toISOString(),
          createdAt: n.createdAt,
          readAt: n.readAt,
          ...stateOf(state, n.id, now),
        })),
        nextBefore: rows.length > PAGE ? (page.at(-1)?.n.id ?? null) : null,
      },
    };
  },
};
