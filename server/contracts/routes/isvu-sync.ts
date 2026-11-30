import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

// SRV-DS-ISVU-SINK (Ductus#2063 c.7282722667): the signed-in person's last
// ISVU sync and whether ISVU did not recognise them in any course, so the
// interface can offer enrolment by code where it did not. There is no call to
// ISVU: app.my_isvu_sync() reads the roster imports an administrator confirmed
// and the course memberships they wrote, and names nobody; who it is comes from
// the session alone. The answer names no course and no other person.

/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });

export const isvuSyncGet = defineRoute({
  id: "profile.isvu-sync.get",
  method: "GET",
  path: "/api/v1/me/isvu-sync",
  inventory: "app/api/me/isvu-sync/route.ts",
  access: "signed_in",
  summary:
    "The caller's own ISVU sync: when the latest confirmed ISVU roster import of a course the caller is an open member of was confirmed (null without one), and unrecognized, true only when the caller's institution has a confirmed ISVU import while the caller is in no course and holds no role but student. Merlin imports, unconfirmed previews and another institution's imports never count.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the caller's last ISVU sync and whether ISVU did not recognise the caller",
      body: closed({
        /** confirmed_at of the latest counted ISVU import; null without one. */
        syncedAt: Type.Union([Instant, Type.Null()]),
        /** ISVU recognised the caller in no course: the interface offers enrolment by code. */
        unrecognized: Type.Boolean(),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(403, "forbidden"), error(503, "unavailable")],
});

export const isvuSyncRoutes = [isvuSyncGet] as const;
