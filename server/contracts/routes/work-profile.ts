import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { LektaProfileId, WorkRulesChoice, WorkRulesChoiceInput } from "./work-rules.ts";

// RAD-PROFIL (ED-OGL-2, Lab-editor BLOK Ductus#2074 c.7821926002; design confirmed by the
// orchestrator c.7823297797): the data and profile of a student's work for the dialog "Podaci i
// profil rada". The fields live in institution.work_profile (migration 20261224030000); the
// rules profile has one source, the rules choice of student.work-rules, and is not duplicated
// here. A change of the rules clears the export settings (null: the defaults of the new
// profile), unless the same change gives new ones. The text of the work is never read or
// written here.

export const WORK_KINDS = [
  "graduate",
  "final",
  "doctoral",
  "specialist",
  "seminar",
  "project",
  "article",
] as const;
export const WorkKind = Type.Union(WORK_KINDS.map((kind) => Type.Literal(kind)));

/** auto, or the id of a structure (the slug shape of a Lekta profile id). */
export const WorkPattern = Type.Union([Type.Literal("auto"), LektaProfileId]);

/** Export settings the server stores but does not interpret: an object of at most 8 KiB. */
export const WorkExportSettings = Type.Record(Type.String({ maxLength: 120 }), Type.Unknown(), {
  maxProperties: 200,
});

const WorkTitle = Type.String({ minLength: 1, maxLength: 300 });
const WorkAuthor = Type.String({ minLength: 1, maxLength: 200 });

export const WorkProfile = closed({
  /** The title of the cover; null while not set. */
  title: Type.Union([WorkTitle, Type.Null()]),
  /** The author of the cover; null while not set. */
  author: Type.Union([WorkAuthor, Type.Null()]),
  kind: Type.Union([WorkKind, Type.Null()]),
  pattern: WorkPattern,
  /** null: the defaults of the rules profile. */
  exportSettings: Type.Union([WorkExportSettings, Type.Null()]),
  /** The rules choice, as student.work-rules.get serves it; null for a reader of the work. */
  rules: Type.Union([WorkRulesChoice, Type.Null()]),
});
export type WorkProfile = Static<typeof WorkProfile>;

export const WorkProfilePatch = Type.Object(
  {
    title: Type.Optional(Type.Union([WorkTitle, Type.Null()])),
    author: Type.Optional(Type.Union([WorkAuthor, Type.Null()])),
    kind: Type.Optional(Type.Union([WorkKind, Type.Null()])),
    pattern: Type.Optional(WorkPattern),
    exportSettings: Type.Optional(Type.Union([WorkExportSettings, Type.Null()])),
    rules: Type.Optional(WorkRulesChoiceInput),
  },
  { additionalProperties: false, minProperties: 1 },
);
export type WorkProfilePatch = Static<typeof WorkProfilePatch>;

const Uuid = Type.String({ pattern: "^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$" });
const READ_ERRORS = [
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(503, "unavailable"),
] as const;

export const studentWorkProfileGet = defineRoute({
  id: "student.work-profile.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/work-profile",
  inventory: "app/api/student/assignments/[assignmentId]/work-profile/route.ts",
  access: "student_enrolled",
  summary:
    "The data and profile of the caller's work on this assignment: title, author, kind, pattern, exportSettings and the rules choice. While nothing is stored the fields are null, pattern is auto and the rules are unit. Only the student of the work reads it here; anybody else, an unknown and a malformed id are the same 404 (C-23).",
  request: { params: closed({ assignmentId: Uuid }) },
  responses: [
    { status: 200, description: "the profile", body: WorkProfile, headers: ["cache-control"] },
  ],
  errors: READ_ERRORS,
});

export const studentWorkProfilePatch = defineRoute({
  id: "student.work-profile.patch",
  method: "PATCH",
  path: "/api/v1/student/assignments/{assignmentId}/work-profile",
  inventory: "app/api/student/assignments/[assignmentId]/work-profile/route.ts",
  access: "student_enrolled",
  summary:
    "Changes the named fields of the caller's work profile, at least one; the others and the text of the work stay as they are. rules changes the rules choice as student.work-rules.put does (other needs a profileId of the Lekta catalogue); a changed choice clears exportSettings to null unless the same change gives them. Only the student of the work changes it; anybody else, an unknown and a malformed id are the same 404 (C-23). A field outside its shape, a mode with a profile it does not take or a profile outside the catalogue is 422. The answer is the profile as it now is.",
  request: {
    params: closed({ assignmentId: Uuid }),
    contentType: "application/json",
    maxBodyBytes: 12288,
    body: WorkProfilePatch,
  },
  responses: [{ status: 200, description: "the profile", body: WorkProfile }],
  errors: [
    ...MUTATION_GUARD,
    ...READ_ERRORS,
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
  ],
});

export const teacherWorkProfileGet = defineRoute({
  id: "teacher.work-profile.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/students/{studentId}/work-profile",
  inventory:
    "app/api/teacher/assignments/[assignmentId]/students/[studentId]/work-profile/route.ts",
  access: "course_teacher",
  summary:
    "The data and profile of a student's work, for a reader of the work (teacher of the course or seminar group, mentor): the same fields as the student reads, with rules null, as the rules choice is the student's. It reads no text of the work. A student, assignment or relation the caller has no access to returns 404 (C-23).",
  request: { params: closed({ assignmentId: Uuid, studentId: Uuid }) },
  responses: [
    { status: 200, description: "the profile", body: WorkProfile, headers: ["cache-control"] },
  ],
  errors: READ_ERRORS,
});

export const workProfileRoutes = [
  studentWorkProfileGet,
  studentWorkProfilePatch,
  teacherWorkProfileGet,
] as const;
