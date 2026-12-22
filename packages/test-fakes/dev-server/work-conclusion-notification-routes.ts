// ED-PREDANO-STUDENT-OSVRT-SRV: notifications.work-conclusions.list.get in the dev fake. The fake
// derives no notice from a closing review, so the caller's list is empty; a cursor is the caller's
// own of these kinds or 404, and nothing is the caller's own here.
import type { Handlers } from "./server.ts";

export const WORK_CONCLUSION_NOTIFICATION_HANDLERS: Handlers = {
  "notifications.work-conclusions.list.get": ({ account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (query.before !== undefined) return { error: "not_found" };
    return { status: 200, body: { notifications: [], nextBefore: null } };
  },
};
