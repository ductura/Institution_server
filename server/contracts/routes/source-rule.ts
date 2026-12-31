import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { DOCUMENT_FORMAT_V5 } from "./document-format.ts";
import { MUTATION_GUARD } from "./shared.ts";

// ED-NOV-16-SRV: the types of sources the instructions of an assignment allow
// and a short note about them, both optional, with the time since which the
// students see them. Only a warning: no submission is refused for it. The
// types are those of a source of document v5, read from the published
// document/format-v5.json and never listed again here, so a type added there is
// accepted at once; on the wire a type is any name of that shape, and the route
// refuses one the format does not have. Database:
// institution.set_assignment_source_rule, app.my_assignment_source_rule,
// app.teacher_assignment_source_rule (20261231060000).

/** Every type a source of document v5 can have, in the order of the format. */
export const ASSIGNMENT_SOURCE_TYPES: readonly string[] = Object.keys(
  DOCUMENT_FORMAT_V5.sourceTypeFields,
);

/** The longest note, in characters, as the check of the column. */
const SOURCE_NOTE_MAX = 500;

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
/** Empty: every type is allowed. A type named twice is the route's 422 (no uniqueItems in a request schema). */
const AllowedTypes = Type.Array(Type.String({ pattern: "^[a-z][A-Za-z]{0,39}$" }), {
  maxItems: 50,
});
const Note = Type.Union([Type.String({ minLength: 1, maxLength: SOURCE_NOTE_MAX }), Type.Null()]);

const answer = {
  status: 200,
  description: "the rule in force and since when",
  body: closed({
    allowedTypes: AllowedTypes,
    note: Note,
    /** Null when the teacher has never set one. */
    setAt: Type.Union([Instant, Type.Null()]),
  }),
  headers: ["cache-control"],
} as const;

export const teacherAssignmentSourceRulePut = defineRoute({
  id: "teacher.assignment-source-rule.put",
  method: "PUT",
  path: "/api/v1/teacher/assignments/{assignmentId}/source-rule",
  inventory: "app/api/teacher/assignments/[assignmentId]/source-rule/route.ts",
  access: "course_teacher",
  summary:
    "The teacher of the assignment sets which types of sources its instructions allow, exactly {allowedTypes, note}: the types by their names in sourceTypeFields of document/format-v5.json, an empty list for every type, and a note of at most 500 characters or null. Only shown to the students as a warning; no submission is refused for it. It may change after publication; the rule in force again changes nothing and keeps its setAt. The types are kept in the order of the format and the note is trimmed; an unknown type, a note without a visible character, or a body that is not exactly this, is 422. A student, another teacher, an unknown or a malformed assignment returns 404.",
  request: {
    params: closed({ assignmentId: Uuid }),
    contentType: "application/json",
    maxBodyBytes: 8_192,
    body: closed({ allowedTypes: AllowedTypes, note: Note }),
  },
  responses: [answer],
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

export const teacherAssignmentSourceRuleGet = defineRoute({
  id: "teacher.assignment-source-rule.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/source-rule",
  inventory: "app/api/teacher/assignments/[assignmentId]/source-rule/route.ts",
  access: "course_teacher",
  summary:
    "The types of sources the assignment allows and the note, as its students read them, for the teacher of the assignment. An empty list means every type; setAt is the time since which the rule stands, null when none was ever set. A student, another teacher, an unknown or a malformed assignment id returns 404.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [answer],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const studentAssignmentSourceRuleGet = defineRoute({
  id: "student.assignment-source-rule.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/source-rule",
  inventory: "app/api/student/assignments/[assignmentId]/source-rule/route.ts",
  access: "student_enrolled",
  summary:
    "The types of sources the assignment allows, the teacher's note and since when they stand, for a student of the assignment; only for a warning beside a source of another type. An empty list means every type; setAt is null when none was ever set. An inaccessible, unknown or malformed assignment id returns 404.",
  request: { params: closed({ assignmentId: Type.String({ minLength: 1 }) }) },
  responses: [answer],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const sourceRuleRoutes = [
  teacherAssignmentSourceRulePut,
  teacherAssignmentSourceRuleGet,
  studentAssignmentSourceRuleGet,
] as const;
