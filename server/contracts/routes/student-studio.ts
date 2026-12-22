import { closed, defineRoute, error } from "../schema/index.ts";

import { WorkId } from "./comments.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { STUDIO_STATE_BYTES, studioChange, studioSnapshot } from "./teacher-studio.ts";

// STUDIO-UGR-S7 (docs/contracts/student-studio-v1.md, confirmed 20. 12. 2026):
// the student's private Studio notebook on her own work, byte for byte the
// shape of teacher.studio.*; only the path and the role differ. It is never
// part of the work, its evidence, submission, export or provenance.
const work = {
  path: "/api/v1/works/{documentId}/studio",
  inventory: "app/api/works/[documentId]/studio/route.ts",
  access: "student_owner",
} as const;

export const studentStudioGet = defineRoute({
  id: "student.studio.get",
  method: "GET",
  ...work,
  summary:
    "Reads this student’s private Studio notebook for her own work, with the account scope and current revision. A first read returns revision 0 and the string {}. Only a student of this work may access her own notebook, also after the work is submitted; teachers, mentors and administrators never read it. Unknown and inaccessible works both return 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    { status: 200, description: "the caller’s private Studio notebook", body: studioSnapshot },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const studentStudioPut = defineRoute({
  id: "student.studio.put",
  method: "PUT",
  ...work,
  summary:
    "Replaces this student’s private Studio notebook for her own work. Send a JSON object encoded as a string of at most 256 KiB in UTF-8, without a base64 data: URL anywhere, the last read revision and account scope. A changed account or stale revision returns 409. The work, its evidence and its submission are unchanged.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    // The outer JSON string escapes quotes and backslashes in the state.
    maxBodyBytes: 2 * STUDIO_STATE_BYTES + 1024,
    body: studioChange,
  },
  responses: [
    { status: 200, description: "the saved notebook and its new revision", body: studioSnapshot },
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

export const studentStudioRoutes = [studentStudioGet, studentStudioPut] as const;
