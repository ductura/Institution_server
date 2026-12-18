import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// IDE-2FA-SRV-NASTAVNIK: the institution setting "teachers must use two-step
// sign-in". Database: 20261224400000 (identity.teacher_second_factor_setting,
// app.teacher_second_factor_read, app.teacher_second_factor_put). OFF by
// default; while it is ON, a confirmed teacher of the institution needs a
// confirmed second factor in the session for every teacher's route
// (server/http/second-factor-gate.ts). Every change is recorded in the
// setting's append-only trail and in the institution's action record.

export const teacherSecondFactorGet = defineRoute({
  id: "institution.teacher-second-factor.get",
  method: "GET",
  path: "/api/v1/institution/teacher-two-step",
  inventory: "app/api/institution/teacher-two-step/route.ts",
  access: "institution_admin",
  summary:
    "Whether the caller's institution asks its teachers for two-step sign-in, for an administrator of it: required is false until an administrator turns it on. No query: any query parameter is 422. A teacher, a student and an account without a confirmed administrator role are 403.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the setting",
      body: closed({ required: Type.Boolean() }),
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

export const teacherSecondFactorPut = defineRoute({
  id: "institution.teacher-second-factor.put",
  method: "PUT",
  path: "/api/v1/institution/teacher-two-step",
  inventory: "app/api/institution/teacher-two-step/route.ts",
  access: "institution_admin",
  summary:
    "An administrator of the institution turns two-step sign-in for its teachers on or off: exactly {required}, at most 1 KiB, sent as application/json. While it is on, a confirmed teacher of the institution needs a confirmed second factor in the session for the teachers' routes, which answer 403 with a reason until then. changed is false when the setting already held this value and nothing is recorded. A malformed body is 422. A teacher, a student and an account without a confirmed administrator role are 403. The institution, the author and the time come from the session and the database clock; the change is recorded in the same transaction. Success follows the database commit.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ required: Type.Boolean() }),
  },
  responses: [
    {
      status: 200,
      description: "the setting is stored",
      body: closed({ changed: Type.Boolean() }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherSecondFactorRoutes = [teacherSecondFactorGet, teacherSecondFactorPut] as const;
