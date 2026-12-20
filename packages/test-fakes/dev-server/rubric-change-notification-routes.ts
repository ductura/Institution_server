// RUBRIKA-STATISTIKA-SRV: notifications.rubric-changes.list.get in the dev fake. The fake derives no
// notice from its rubric changes, so the caller's list is empty; a cursor is the caller's own of
// the kind or 404, and nothing is the caller's own here.
import type { Handlers } from "./server.ts";

export const RUBRIC_CHANGE_NOTIFICATION_HANDLERS: Handlers = {
  "notifications.rubric-changes.list.get": ({ account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (query.before !== undefined) return { error: "not_found" };
    return { status: 200, body: { notifications: [], nextBefore: null } };
  },
};
