import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

// APP-ADMIN-PRIJAVA (Ductus#2071; Daniel 10. and 12. 12. 2026.): the
// application administrator signs in with an ordinary AAI@EduHr account (D-09);
// what makes the account one is a row in identity.app_admin naming it, written
// only by the owner of the platform outside the application, as a superuser
// (migration 20261223250000_app_admin_login.sql). This route is the account's
// own check, the way infrastructure.permission.get is for the permission
// infrastructure.

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });

/** The scopes of permissions table v2 that open something (never "none"). */
export const APP_ADMIN_RIGHT_SCOPES = [
  "own",
  "relation",
  "own_institution",
  "own_institution_summary",
  "all",
] as const;

export const AppAdminRight = closed({
  action: Type.String({ pattern: "^[a-z][a-z_]*$", maxLength: 64 }),
  scope: literals(APP_ADMIN_RIGHT_SCOPES),
});

export const appAdminGet = defineRoute({
  id: "app-admin.me.get",
  method: "GET",
  path: "/api/v1/app-admin",
  inventory: "app/api/app-admin/route.ts",
  access: "signed_in",
  summary:
    "The caller's own standing as application administrator: since when, and the rights of permissions table v2 for that account kind that are not none. Only an account that the owner of the platform named application administrator outside the application (identity.app_admin, a row in force) gets 200; every other account, a student, a teacher, an institution administrator, a network engineer or one whose row was revoked, is 403. The application administrator signs in with an ordinary AAI@EduHr account. The rights are an upper bound; the database decides each action. Without a live session 401.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the caller is an application administrator",
      body: closed({
        kind: Type.Literal("app_admin"),
        since: Instant,
        rights: Type.Array(AppAdminRight, { maxItems: 64 }),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const appAdminRoutes = [appAdminGet] as const;
