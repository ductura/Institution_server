// POST-SRV-SAZETAK: notifications.digest.list.get in the dev fake. The fake keeps no personal
// digest schedule and no unread counts per group, so it makes no digest: every account reads an
// empty page, and any cursor is not one of its own digests (404), as the server answers for an
// account whose digest is off.
import type { Handlers } from "./server.ts";

export const NOTIFICATION_DIGEST_HANDLERS: Handlers = {
  "notifications.digest.list.get": ({ account, query }) => {
    if (account === null) return { error: "unauthorized" };
    if (query.before !== undefined) return { error: "not_found" };
    return { status: 200, body: { notifications: [], nextBefore: null } };
  },
};
