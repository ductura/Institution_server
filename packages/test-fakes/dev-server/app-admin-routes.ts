// APP-ADMIN-PRIJAVA in the dev fake: GET /api/v1/app-admin. The fake has no
// application administrator account kind, so the fake's operator account (the
// network engineer "operater") stands in for the one account the owner named
// outside the application; every other account is 403. The rights are the
// cells of permissions table v2 for app_admin, as the real handler lists them.
// All values are invented.
import { ACTIONS, scopeOf } from "../../../server/roles/index.ts";

import type { Handlers } from "./server.ts";

/** The invented time the standing-in account became application administrator. */
const SINCE = "2026-12-12T08:00:00.000Z";

export const APP_ADMIN_HANDLERS: Handlers = {
  "app-admin.me.get": ({ account, header, query }) => {
    const site = header("sec-fetch-site");
    if (site !== undefined && site !== "same-origin") return { error: "forbidden" };
    if (account === null) return { error: "unauthorized" };
    if (Object.keys(query).length > 0) return { error: "invalid_input" };
    if (account.key !== "operater") return { error: "forbidden" };
    const rights = ACTIONS.flatMap((action) => {
      const scope = scopeOf("app_admin", action);
      return scope === "none" ? [] : [{ action, scope }];
    });
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: { kind: "app_admin", since: SINCE, rights },
    };
  },
};
