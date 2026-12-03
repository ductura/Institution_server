import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

export const assignmentGradeGet = defineRoute({
  id: "teacher.assignment-grade.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/grade",
  inventory: "app/api/teacher/assignments/[assignmentId]/grade/route.ts",
  access: "course_teacher",
  summary:
    "Checks whether the assignment is eligible for grading. Practice assignments return 409. Only a teacher of the assignment can read the result.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [
    { status: 200, description: "eligible", body: closed({ eligible: Type.Literal(true) }) },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(409, "practice_assignment"),
    error(503, "unavailable"),
  ],
});

// SRV-ED-PROFIL-ALATI (ED-CIJELI B64, Ductus#2063; docs/contracts/profile-tools-v1.md): the extra
// tools of an assignment's profile that the student's editor offers: formula, code (code block) and
// chem (chemical formula). The teacher of the assignment reads and sets them here; the student of the
// assignment reads them in student.assignment-profile-tools.get. None by default, so an assignment
// that never named them offers the editor's basic tools only. The tools are an aid of the editor:
// they enter no evidence, receipt, grade or export. Every change is recorded with its author and time
// (audit.profile_tools_event). Database: institution.profile_tools_setting,
// institution.set_profile_tools, institution.student_profile_tools (20261221560000).

/** One extra tool of the editor. */
export const ProfileTool = Type.Union([
  Type.Literal("formula"),
  Type.Literal("code"),
  Type.Literal("chem"),
]);
/**
 * The tools in force: each at most once, always in the order formula, code, chem; [] is none.
 * Repeated tools in a request are the server's 422 (uniqueItems is not in the generated validator).
 */
export const ProfileTools = Type.Array(ProfileTool, { maxItems: 3 });

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** Date.toISOString of a finite instant. */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const ProfileToolsSetting = closed({
  tools: ProfileTools,
  /** Null: never changed, none by default. */
  changedAt: Type.Union([Instant, Type.Null()]),
});
const PROFILE_TOOLS_PATH = "/api/v1/teacher/assignments/{assignmentId}/profile-tools";
const PROFILE_TOOLS_INVENTORY = "app/api/teacher/assignments/[assignmentId]/profile-tools/route.ts";

export const teacherAssignmentProfileToolsGet = defineRoute({
  id: "teacher.assignment-profile-tools.get",
  method: "GET",
  path: PROFILE_TOOLS_PATH,
  inventory: PROFILE_TOOLS_INVENTORY,
  access: "course_teacher",
  summary:
    "The extra editor tools of the assignment's profile (formula, code, chem; none by default) and when they were last changed, for the teacher of the assignment. A student, another teacher, an administrator, an unknown or a malformed assignment returns 404.",
  request: { params: closed({ assignmentId: Uuid }) },
  responses: [
    {
      status: 200,
      description: "the tools in force",
      body: ProfileToolsSetting,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherAssignmentProfileToolsPut = defineRoute({
  id: "teacher.assignment-profile-tools.put",
  method: "PUT",
  path: PROFILE_TOOLS_PATH,
  inventory: PROFILE_TOOLS_INVENTORY,
  access: "course_teacher",
  summary:
    "The teacher of the assignment sets the extra editor tools of its profile, exactly {tools}: each of formula, code, chem at most once, in any order; [] removes them all. They are kept and returned in the order formula, code, chem. Every change is recorded with its author and time in the same transaction; setting the tools in force changes nothing and returns them. An unknown or a repeated tool, or a body that is not exactly this, is 422. A student, another teacher, an administrator, an unknown or a malformed assignment returns 404.",
  request: {
    params: closed({ assignmentId: Uuid }),
    contentType: "application/json",
    maxBodyBytes: 256,
    body: closed({ tools: ProfileTools }),
  },
  responses: [
    {
      status: 200,
      description: "the tools in force",
      body: ProfileToolsSetting,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const assignmentProfileToolsRoutes = [
  teacherAssignmentProfileToolsGet,
  teacherAssignmentProfileToolsPut,
] as const;
