import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { WorkId } from "./comments.ts";
import { MUTATION_GUARD } from "./shared.ts";

export const STUDIO_STATE_BYTES = 256 * 1024;
const state = Type.String({ minLength: 2, maxLength: STUDIO_STATE_BYTES });
const scope = Type.String({ pattern: "^[0-9a-f]{64}$" });
// STUDIO-UGR-S7: the student's notebook (student-studio.ts) has exactly this shape.
export const studioSnapshot = closed({
  revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
  state,
  scope,
});
export const studioChange = closed({
  revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 }),
  state,
  scope,
});
const work = {
  path: "/api/v1/teacher/works/{documentId}/studio",
  inventory: "app/api/teacher/works/[documentId]/studio/route.ts",
  access: "course_teacher",
} as const;

export const teacherStudioGet = defineRoute({
  id: "teacher.studio.get",
  method: "GET",
  ...work,
  summary:
    "Reads this teacher’s private Studio state for a work, with the account scope and current revision. A first read returns revision 0 and the string {}. Only a teacher of this work may access their own state. Unknown and inaccessible works both return 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    { status: 200, description: "the caller’s private Studio state", body: studioSnapshot },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherStudioPut = defineRoute({
  id: "teacher.studio.put",
  method: "PUT",
  ...work,
  summary:
    "Replaces this teacher’s private Studio state for a work. Send a JSON object encoded as a string of at most 256 KiB in UTF-8, the last read revision and account scope. A changed account or stale revision returns 409. The work itself is unchanged.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    // The outer JSON string escapes quotes and backslashes in the state.
    maxBodyBytes: 2 * STUDIO_STATE_BYTES + 1024,
    body: studioChange,
  },
  responses: [
    { status: 200, description: "the saved state and its new revision", body: studioSnapshot },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherStudioRoutes = [teacherStudioGet, teacherStudioPut] as const;
