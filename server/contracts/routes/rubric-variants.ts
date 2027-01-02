import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { RUBRIC_MAX_CRITERIA, RubricCriterion } from "./assignment-rubric.ts";
import { MUTATION_GUARD } from "./shared.ts";

// OC-225, OC-226 and OC-309: the rubric of an assignment in other languages and in plain language.
// The rubric (assignment-rubric.ts) is always the authoritative text, in authoritativeLanguage. A
// variant is the same rubric in other words: the same criteria in the same order, and no weight or
// points, which are only the rubric's (teacher.assignment-rubric-scale.get). It belongs to one
// version of the rubric, and a student reads it only once a teacher confirmed that very text after
// an expert check. Nothing here translates by itself. Database: migration 20270102260000.

const AssignmentId = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** The most variants of one assignment. */
const MAX_VARIANTS = 20;
const Language = Type.String({
  pattern: "^[a-z]{2,3}(-(Latn|Cyrl))?$",
  description: "ISO 639 code in lower case, with -Latn or -Cyrl where both scripts are in use",
});
const Version = Type.Integer({ minimum: 0, maximum: 2_147_483_647 });
const Plain = Type.Boolean({ description: "true for the text in plain language" });
const Criteria = Type.Array(RubricCriterion, { minItems: 1, maxItems: RUBRIC_MAX_CRITERIA });

const head = {
  /** The latest version of the rubric; 0 while the teacher set none. */
  version: Version,
  authoritativeLanguage: Type.Union([Language, Type.Null()], {
    description:
      "The language of the rubric itself, the only authoritative text; null until the teacher says it",
  }),
};
export const TeacherRubricVariants = closed({
  ...head,
  variants: Type.Array(
    closed({
      language: Language,
      plain: Plain,
      criteria: Criteria,
      /** Counts the texts of this variant, from 1. */
      revision: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
      /** The version of the rubric it was written for; under version it has to be written again. */
      rubricVersion: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
      confirmedAt: Type.Union([
        Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" }),
        Type.Null(),
      ]),
    }),
    { maxItems: MAX_VARIANTS },
  ),
});
export type TeacherRubricVariants = Static<typeof TeacherRubricVariants>;

export const StudentRubricVariants = closed({
  ...head,
  variants: Type.Array(closed({ language: Language, plain: Plain, criteria: Criteria }), {
    maxItems: MAX_VARIANTS,
  }),
});
export type StudentRubricVariants = Static<typeof StudentRubricVariants>;

const params = closed({ assignmentId: AssignmentId });
const teacherAnswer = {
  status: 200,
  description: "the language of the rubric and the latest text of every variant",
  body: TeacherRubricVariants,
  headers: ["cache-control"],
} as const;
const READ_ERRORS = [
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(503, "unavailable"),
] as const;
const WRITE_ERRORS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(422, "invalid_input"),
] as const;

export const teacherAssignmentRubricVariantsGet = defineRoute({
  id: "teacher.assignment-rubric-variants.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/rubric/variants",
  inventory: "app/api/teacher/assignments/[assignmentId]/rubric/variants/route.ts",
  access: "course_teacher",
  summary:
    "The rubric of an assignment in other languages and in plain language, for a teacher of it: {version, authoritativeLanguage, variants}. The rubric itself (teacher.assignment-rubric.get) is the authoritative text and is not among the variants. Each variant is its latest text, confirmed or not, ordered by language and the plain one second. One with a rubricVersion under version was written for an earlier rubric: no student reads it, and it is given only to translate from. A student, a teacher of another course, another institution, an unknown and a malformed assignment id all read the same 404.",
  request: { params },
  responses: [teacherAnswer],
  errors: READ_ERRORS,
});

export const teacherAssignmentRubricLanguagePut = defineRoute({
  id: "teacher.assignment-rubric-language.put",
  method: "PUT",
  path: "/api/v1/teacher/assignments/{assignmentId}/rubric/language",
  inventory: "app/api/teacher/assignments/[assignmentId]/rubric/language/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the assignment says in which language its rubric is written, exactly {language}; that text is the authoritative one. It changes no word, version or mark. A variant in that language that is not in plain language is no longer given, because the rubric itself is that text. The answer is as teacher.assignment-rubric-variants.get. A student, a teacher of another course, another institution and an unknown assignment are the same 404.",
  request: {
    params,
    contentType: "application/json",
    maxBodyBytes: 1_024,
    body: closed({ language: Language }),
  },
  responses: [teacherAnswer],
  errors: [...WRITE_ERRORS, error(503, "unavailable")],
});

export const teacherAssignmentRubricVariantPut = defineRoute({
  id: "teacher.assignment-rubric-variant.put",
  method: "PUT",
  path: "/api/v1/teacher/assignments/{assignmentId}/rubric/variants",
  inventory: "app/api/teacher/assignments/[assignmentId]/rubric/variants/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the assignment adds a text of one variant of its rubric, exactly {language, plain, rubricVersion, expectedRevision, criteria}. criteria are those of the rubric in other words: the same ids in the same order, three levels each, a descriptor exactly where the rubric has one; any difference, and any weight or points, is 422 invalid_input, as is the language of the rubric without plain and a variant over 20. 409 conflict when rubricVersion is not the latest version, expectedRevision is not the last revision of the variant (0 when none), or the language of the rubric is not said yet. The new text is unconfirmed and takes the place of the one before it at once, so the students read none until it is confirmed. The answer is as teacher.assignment-rubric-variants.get. A student, a teacher of another course, another institution and an unknown assignment are the same 404.",
  request: {
    params,
    contentType: "application/json",
    maxBodyBytes: 32_768,
    body: closed({
      language: Language,
      plain: Plain,
      rubricVersion: Version,
      expectedRevision: Version,
      criteria: Criteria,
    }),
  },
  responses: [teacherAnswer],
  errors: [...WRITE_ERRORS, error(409, "conflict"), error(503, "unavailable")],
});

export const teacherAssignmentRubricVariantConfirmationPost = defineRoute({
  id: "teacher.assignment-rubric-variant-confirmation.post",
  method: "POST",
  path: "/api/v1/teacher/assignments/{assignmentId}/rubric/variants/confirmation",
  inventory: "app/api/teacher/assignments/[assignmentId]/rubric/variants/confirmation/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the assignment confirms that a text of one variant was checked by someone who knows the subject and the language, exactly {language, plain, revision}; from then on the students read it. Only the last text, and only of the latest version of the rubric, else 409 conflict. Confirming it again changes nothing and keeps the first time. Who confirmed is kept and is not in the answer. The answer is as teacher.assignment-rubric-variants.get. A student, a teacher of another course, another institution and an unknown assignment are the same 404.",
  request: {
    params,
    contentType: "application/json",
    maxBodyBytes: 1_024,
    body: closed({
      language: Language,
      plain: Plain,
      revision: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
    }),
  },
  responses: [teacherAnswer],
  errors: [...WRITE_ERRORS, error(409, "conflict"), error(503, "unavailable")],
});

export const studentAssignmentRubricVariantsGet = defineRoute({
  id: "student.assignment-rubric-variants.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/rubric/variants",
  inventory: "app/api/student/assignments/[assignmentId]/rubric/variants/route.ts",
  access: "student_enrolled",
  summary:
    "The rubric of an assignment the caller is enrolled in, in other languages and in plain language: {version, authoritativeLanguage, variants}, a variant being {language, plain, criteria}. Only confirmed texts of the latest version are given; that an unconfirmed one exists is not said. The rubric itself (student.assignment-rubric.get) is the authoritative text, and its weights and points hold for every variant. A teacher, a student of another course, another institution, an unknown and a malformed assignment id all read the same 404.",
  request: { params },
  responses: [
    {
      status: 200,
      description: "the language of the rubric and its confirmed variants",
      body: StudentRubricVariants,
      headers: ["cache-control"],
    },
  ],
  errors: READ_ERRORS,
});

export const rubricVariantRoutes = [
  teacherAssignmentRubricVariantsGet,
  teacherAssignmentRubricLanguagePut,
  teacherAssignmentRubricVariantPut,
  teacherAssignmentRubricVariantConfirmationPost,
  studentAssignmentRubricVariantsGet,
] as const;
