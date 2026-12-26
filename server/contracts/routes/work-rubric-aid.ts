import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD, ShownSubmissionId } from "./shared.ts";

// STUDIO-07-SRV (Ductura Studio 60, functions 11, 12 and 19): the teacher's own aids on one
// criterion of the rubric of a work, kept like the marks of work-rubric.ts and as private: the
// passages of the work the teacher linked to the criterion (so the Studio reads only those for
// the chosen criterion) and up to 8 reasoned examples. A criterion is one of the latest rubric
// version of the assignment (the six default ones while none is set). There is no number, sum,
// grade or rank in an aid and none is computed from it. Only the teacher of the work who wrote
// an aid reads it; no student route, summary, export or submission carries one, the teacher
// shares an example through a comment as before. Identity, institution and author are never in
// the request: the session decides.

const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)(?![\\s\\S])`,
});
const CriterionId = Type.String({ pattern: "^[a-z0-9][a-z0-9_-]{0,31}$" });

/** The most passages linked to one criterion. */
export const RUBRIC_AID_MAX_PASSAGES = 20;
/** The most examples kept beside one criterion. */
export const RUBRIC_AID_MAX_EXAMPLES = 8;

/** A passage of the work: the block id the editor gives it, 1 to 128 of A-Z a-z 0-9 _ . : -. */
const PassageId = Type.String({ pattern: "^[A-Za-z0-9_.:-]{1,128}$" });
const Passages = Type.Array(PassageId, { maxItems: RUBRIC_AID_MAX_PASSAGES });

export const RubricAidExample = closed({
  /** A good example or one for improvement. */
  kind: Type.Union([Type.Literal("good"), Type.Literal("problem")]),
  title: Type.String({ minLength: 1, maxLength: 100 }),
  /** An invented passage; never a real student's text. */
  text: Type.String({ minLength: 1, maxLength: 1600 }),
  /** What can be learned from the example. */
  why: Type.String({ minLength: 1, maxLength: 1200 }),
});
export type RubricAidExample = Static<typeof RubricAidExample>;
const Examples = Type.Array(RubricAidExample, { maxItems: RUBRIC_AID_MAX_EXAMPLES });

export const WorkRubricAid = closed({
  criterionId: CriterionId,
  passages: Passages,
  examples: Examples,
});
export type WorkRubricAid = Static<typeof WorkRubricAid>;

export const WorkRubricAids = closed({
  /** The rubric version the aids are bound to; 0 while the teacher set no rubric. */
  rubricVersion: Type.Integer({ minimum: 0, maximum: 2_147_483_647 }),
  /** One entry per criterion of that version, in the rubric's order, empty lists where unset. */
  criteria: Type.Array(WorkRubricAid, { minItems: 1, maxItems: 12 }),
});
export type WorkRubricAids = Static<typeof WorkRubricAids>;

export const teacherWorkRubricAidsGet = defineRoute({
  id: "teacher.work-rubric-aids.get",
  method: "GET",
  path: "/api/v1/teacher/works/{documentId}/rubric-aids",
  inventory: "app/api/teacher/works/[documentId]/rubric-aids/route.ts",
  access: "course_teacher",
  summary:
    "The caller's own aids on a work for the latest rubric version of its assignment: {rubricVersion, criteria}, one {criterionId, passages, examples} per criterion in the rubric's order, passages the ids of the linked passages and examples the kept examples {kind, title, text, why}, both empty where nothing is set. rubricVersion is 0 and the criteria are the six default ones while the teacher set no rubric. Only the teacher of the work who wrote the aids reads them; the student of the work, another teacher, a teacher of another course, another institution, an unknown work and a malformed id all read the same 404. The read writes nothing in the access log.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the aids of the latest rubric version",
      body: WorkRubricAids,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherWorkRubricPassagesPut = defineRoute({
  id: "teacher.work-rubric-passages.put",
  method: "PUT",
  path: "/api/v1/teacher/works/{documentId}/rubric/{criterionId}/passages",
  inventory: "app/api/teacher/works/[documentId]/rubric/[criterionId]/passages/route.ts",
  access: "course_teacher",
  summary:
    "Replaces the passages linked to one criterion of the latest rubric version: exactly {passages}, at most 8 KiB, sent as application/json. passages is 0 to 20 distinct ids (a repeated id is 422) of 1 to 128 characters of A-Z, a-z, 0-9, _, ., : and -; an empty list clears the link. The examples of the criterion are left as they are. Anything else is 422 invalid_input. Answers the saved {criterionId, passages, examples}. Only the teacher of the work; the student, another teacher, an unknown work and a criterion that is not in the latest rubric version read the same 404. The author comes from the session, never from the body.",
  request: {
    params: closed({ documentId: WorkId, criterionId: CriterionId }),
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: closed({ passages: Passages }),
  },
  responses: [
    {
      status: 200,
      description: "the saved aid",
      body: WorkRubricAid,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherWorkRubricPassagesForSubmissionPut = defineRoute({
  id: "teacher.work-rubric-passages-for-submission.put",
  method: "PUT",
  path: "/api/v1/teacher/works/{documentId}/rubric/{criterionId}/passages/submission",
  inventory: "app/api/teacher/works/[documentId]/rubric/[criterionId]/passages/submission/route.ts",
  access: "course_teacher",
  summary:
    "ARH-C1: teacher.work-rubric-passages.put for the submission the teacher was shown: the same body and answer, with expectedSubmissionId. The link is written only while that is still the live submission of the work, null while it has none; any other is 409 conflict and nothing is written. Only the teacher of the work; the student, another teacher, an unknown work and an unknown criterion read the same 404.",
  request: {
    params: closed({ documentId: WorkId, criterionId: CriterionId }),
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: closed({ passages: Passages, expectedSubmissionId: ShownSubmissionId }),
  },
  responses: [
    {
      status: 200,
      description: "the saved aid",
      body: WorkRubricAid,
      headers: ["cache-control"],
    },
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

export const teacherWorkRubricPassagesForVersionPut = defineRoute({
  id: "teacher.work-rubric-passages-for-version.put",
  method: "PUT",
  path: "/api/v1/teacher/works/{documentId}/rubric/{criterionId}/passages/submission/version",
  inventory:
    "app/api/teacher/works/[documentId]/rubric/[criterionId]/passages/submission/version/route.ts",
  access: "course_teacher",
  summary:
    "OC-50: replace the linked passages only for the shown submission (null if none) and the rubricVersion returned by teacher.work-rubric-aids.get (0 for the default rubric). A changed submission or rubric returns 409 conflict without a write, even if the criterion id is unchanged. Only the teacher of the work. An unknown work, no relationship and an unknown criterion of the expected version all give 404.",
  request: {
    params: closed({ documentId: WorkId, criterionId: CriterionId }),
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: closed({
      passages: Passages,
      expectedSubmissionId: ShownSubmissionId,
      expectedRubricVersion: Type.Integer({ minimum: 0, maximum: 2_147_483_647 }),
    }),
  },
  responses: [
    {
      status: 200,
      description: "the saved aid",
      body: WorkRubricAid,
      headers: ["cache-control"],
    },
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

export const teacherWorkRubricExamplesPut = defineRoute({
  id: "teacher.work-rubric-examples.put",
  method: "PUT",
  path: "/api/v1/teacher/works/{documentId}/rubric/{criterionId}/examples",
  inventory: "app/api/teacher/works/[documentId]/rubric/[criterionId]/examples/route.ts",
  access: "course_teacher",
  summary:
    "Replaces the reasoned examples kept beside one criterion of the latest rubric version: exactly {examples}, at most 32 KiB, sent as application/json. examples is 0 to 8 objects of exactly {kind good or problem, title 1 to 100 characters, text 1 to 1600, why 1 to 1200}, written without control characters; an empty list clears them. The linked passages of the criterion are left as they are. Anything else is 422 invalid_input. Answers the saved {criterionId, passages, examples}. Only the teacher of the work; the student, another teacher, an unknown work and a criterion that is not in the latest rubric version read the same 404. The author comes from the session, never from the body.",
  request: {
    params: closed({ documentId: WorkId, criterionId: CriterionId }),
    contentType: "application/json",
    maxBodyBytes: 32 * 1024,
    body: closed({ examples: Examples }),
  },
  responses: [
    {
      status: 200,
      description: "the saved aid",
      body: WorkRubricAid,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherWorkRubricExamplesForSubmissionPut = defineRoute({
  id: "teacher.work-rubric-examples-for-submission.put",
  method: "PUT",
  path: "/api/v1/teacher/works/{documentId}/rubric/{criterionId}/examples/submission",
  inventory: "app/api/teacher/works/[documentId]/rubric/[criterionId]/examples/submission/route.ts",
  access: "course_teacher",
  summary:
    "ARH-C1: teacher.work-rubric-examples.put for the submission the teacher was shown: the same body and answer, with expectedSubmissionId. The list is written only while that is still the live submission of the work, null while it has none; any other is 409 conflict and nothing is written. Only the teacher of the work; the student, another teacher, an unknown work and an unknown criterion read the same 404.",
  request: {
    params: closed({ documentId: WorkId, criterionId: CriterionId }),
    contentType: "application/json",
    maxBodyBytes: 32 * 1024,
    body: closed({ examples: Examples, expectedSubmissionId: ShownSubmissionId }),
  },
  responses: [
    {
      status: 200,
      description: "the saved aid",
      body: WorkRubricAid,
      headers: ["cache-control"],
    },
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

export const workRubricAidRoutes = [
  teacherWorkRubricAidsGet,
  teacherWorkRubricPassagesPut,
  teacherWorkRubricPassagesForSubmissionPut,
  teacherWorkRubricPassagesForVersionPut,
  teacherWorkRubricExamplesPut,
  teacherWorkRubricExamplesForSubmissionPut,
] as const;
