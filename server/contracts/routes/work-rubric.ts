import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import {
  AssignmentRubricTeacher,
  RUBRIC_MAX_CRITERIA,
  RubricCriterion,
} from "./assignment-rubric.ts";
import { requestKeyAnswering, RequestKeyWithConflict } from "./request-key.ts";
import { ExpectedShownSubmissionId, MUTATION_GUARD, ShownSubmissionId } from "./shared.ts";

// SRV-V17-RUBRIC-LEVEL (Ductus#2055, val 17): the teacher's mark of a level per criterion of the
// assignment's rubric (SRV-V17-RUBRIC-DEF), on one work, like a private note (D-130). A level is
// 0, 1 or 2, the position of the level in the criterion from the lowest to the highest, or null;
// there is no number of points, sum, weight, grade or rank in a mark and none is computed from it
// here; a sum the teacher switches on for the assignment is teacher.work-points.get (OC-9). A mark names the rubric version it was made against, and the routes read and write
// the latest version only; while the teacher set no rubric the version is 0 and the criteria are
// the six default ones. Only the teacher of the work who wrote a mark reads it. No student route,
// summary, export or submission carries a mark. Identity, institution and author are never in the
// request: the session decides. Separate from the six private working criteria (SRV-1107).

const CODE_POINT = "[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]";
/** A work id (evidence.document.id): 1 to 256 code points, trimmed, no control character. */
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)(?![\\s\\S])`,
});
/** 0 the lowest level of the criterion, 1 the middle, 2 the highest: a position, never points. */
const Level = Type.Union([Type.Literal(0), Type.Literal(1), Type.Literal(2), Type.Null()]);
/** A short note: 1 to 2000 characters, as a comment body; null when none. */
const Note = Type.Union([Type.String({ minLength: 1, maxLength: 2000 }), Type.Null()]);
const CriterionId = Type.String({ pattern: "^[a-z0-9][a-z0-9_-]{0,31}$" });

export const WorkRubricMark = closed({
  criterionId: CriterionId,
  level: Level,
  note: Note,
});
export type WorkRubricMark = Static<typeof WorkRubricMark>;

export const WorkRubricMarks = closed({
  /** The rubric version the marks are bound to; 0 while the teacher set no rubric. */
  rubricVersion: Type.Integer({ minimum: 0, maximum: 2_147_483_647 }),
  /** One entry per criterion of that version, in the rubric's order, unmarked ones with nulls. */
  marks: Type.Array(WorkRubricMark, { minItems: 1, maxItems: 12 }),
});
export type WorkRubricMarks = Static<typeof WorkRubricMarks>;

export const teacherWorkRubricGet = defineRoute({
  id: "teacher.work-rubric.get",
  method: "GET",
  path: "/api/v1/teacher/works/{documentId}/rubric",
  inventory: "app/api/teacher/works/[documentId]/rubric/route.ts",
  access: "course_teacher",
  summary:
    "The caller's own marks on a work for the latest rubric version of its assignment: {rubricVersion, marks}, one {criterionId, level, note} per criterion in the rubric's order, level 0, 1, 2 or null and note or null where nothing is set. rubricVersion is 0 and the marks cover the six default criteria while the teacher set no rubric. No number, sum, grade or rank. Only the teacher of the work who wrote the marks reads them; the student of the work, another teacher, a teacher of another course, another institution, an unknown work and a malformed id all read the same 404. The read writes nothing in the access log.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the marks of the latest rubric version",
      body: WorkRubricMarks,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

const UUID = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
const ExpectedSubmissionId = Type.Optional(
  Type.String({
    pattern: UUID,
    description:
      "ARH-C1: the live submission the teacher was shown. When the work has another one, or none, the answer is 409 conflict and nothing is written. Without the field nothing is compared.",
  }),
);

const RequestKey = Type.Optional(
  Type.String({
    pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
    description:
      "ARH-C1: one key per press of the button, repeated when the same request is sent again. The same key with the same content writes nothing more and answers as the first time, from what is stored now; with other content it is 409 conflict. Kept for 24 hours, for the caller and this action only. Without the field every request is a new one.",
  }),
);

export const teacherWorkRubricMarkPut = defineRoute({
  id: "teacher.work-rubric-mark.put",
  method: "PUT",
  path: "/api/v1/teacher/works/{documentId}/rubric/{criterionId}",
  inventory: "app/api/teacher/works/[documentId]/rubric/[criterionId]/route.ts",
  access: "course_teacher",
  summary:
    "Sets the level and the note of one criterion of the latest rubric version, replacing both: exactly {level, note}, at most 8 KiB, sent as application/json. level is 0, 1, 2 or null, note 1 to 2000 characters or null; a null for both clears the mark. Anything else, and any other number, is 422 invalid_input. Answers the saved {criterionId, level, note}. Only the teacher of the work; the student, another teacher, an unknown work and a criterion that is not in the latest rubric version read the same 404. The author comes from the session, never from the body.",
  request: {
    params: closed({ documentId: WorkId, criterionId: Type.String({ minLength: 1 }) }),
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: closed({ level: Level, note: Note }),
  },
  responses: [
    {
      status: 200,
      description: "the saved mark",
      body: WorkRubricMark,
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

export const teacherWorkRubricMarkForSubmissionPut = defineRoute({
  id: "teacher.work-rubric-mark-for-submission.put",
  method: "PUT",
  path: "/api/v1/teacher/works/{documentId}/rubric/{criterionId}/submission",
  inventory: "app/api/teacher/works/[documentId]/rubric/[criterionId]/submission/route.ts",
  access: "course_teacher",
  summary:
    "ARH-C1: teacher.work-rubric-mark.put for the submission the teacher was shown: {level, note, expectedSubmissionId}, at most 8 KiB, sent as application/json. The mark is saved only while expectedSubmissionId is the live submission of the work; another one, or none, is 409 conflict and nothing is written. level, note, the answer and every other refusal are those of teacher.work-rubric-mark.put; whoever is not the teacher of the work reads the same 404 whatever the id. The author comes from the session, never from the body.",
  request: {
    params: closed({ documentId: WorkId, criterionId: Type.String({ minLength: 1 }) }),
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: closed({
      level: Level,
      note: Note,
      expectedSubmissionId: Type.String({ pattern: UUID }),
      requestKey: RequestKey,
    }),
  },
  responses: [
    {
      status: 200,
      description: "the saved mark",
      body: WorkRubricMark,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(409, "conflict"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherWorkRubricMarkForDraftPut = defineRoute({
  id: "teacher.work-rubric-mark-for-draft.put",
  method: "PUT",
  path: "/api/v1/teacher/works/{documentId}/rubric/{criterionId}/draft",
  inventory: "app/api/teacher/works/[documentId]/rubric/[criterionId]/draft/route.ts",
  access: "course_teacher",
  summary:
    "ARH-C1: teacher.work-rubric-mark.put for a work the teacher was shown without a submission: exactly {level, note}, at most 8 KiB, sent as application/json. The mark is saved only while the work has no live submission; one that was handed in meanwhile, recorded or not yet, is 409 conflict and nothing is written. A withdrawn or returned submission is none. level, note, the answer and every other refusal are those of teacher.work-rubric-mark.put; whoever is not the teacher of the work reads the same 404. The author comes from the session, never from the body.",
  request: {
    params: closed({ documentId: WorkId, criterionId: Type.String({ minLength: 1 }) }),
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: closed({ level: Level, note: Note }),
  },
  responses: [
    {
      status: 200,
      description: "the saved mark",
      body: WorkRubricMark,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(409, "conflict"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

const ExerciseRubricVersion = Type.Integer({ minimum: 0, maximum: 2_147_483_647 });
const ExerciseRubricSelection = closed({
  criterionId: CriterionId,
  level: Type.Union([Type.Literal(0), Type.Literal(1), Type.Literal(2)]),
});
const ExerciseRubricFields = {
  rubricVersion: ExerciseRubricVersion,
  selectedLevels: Type.Array(ExerciseRubricSelection, { maxItems: RUBRIC_MAX_CRITERIA }),
  feedback: Note,
};
export const ExerciseRubricPublicationInput = closed({
  ...ExerciseRubricFields,
  expectedSubmissionId: ExpectedShownSubmissionId,
});
export type ExerciseRubricPublicationInput = Static<typeof ExerciseRubricPublicationInput>;

const ExercisePublishedAt = Type.String({
  pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$",
});
export const ExerciseRubricPublication = closed({
  ...ExerciseRubricFields,
  publishedAt: ExercisePublishedAt,
});
export type ExerciseRubricPublication = Static<typeof ExerciseRubricPublication>;

const PublishedExerciseRubric = closed({
  ...ExerciseRubricPublication.properties,
  // Null for version 0, whose six default criteria are part of the assignment-rubric contract.
  criteria: Type.Union([
    Type.Array(RubricCriterion, { minItems: 1, maxItems: RUBRIC_MAX_CRITERIA }),
    Type.Null(),
  ]),
});
export const StudentExerciseRubricPublication = closed({
  publication: Type.Union([PublishedExerciseRubric, Type.Null()]),
});
export type StudentExerciseRubricPublication = Static<typeof StudentExerciseRubricPublication>;

export const teacherExerciseRubricPublicationPut = defineRoute({
  id: "teacher.exercise-rubric-publication.put",
  method: "PUT",
  path: "/api/v1/teacher/works/{documentId}/rubric-publication",
  inventory: "app/api/teacher/works/[documentId]/rubric-publication/route.ts",
  access: "course_teacher",
  summary:
    "Explicitly publishes selected rubric levels and separate feedback on a practice work. The supplied version must still be the current assignment rubric. The work relationship and institution come from the session. Private working marks and notes are never read. At least one selected level or feedback is required. Levels are positions, with no grades, totals or points.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
    body: ExerciseRubricPublicationInput,
  },
  responses: [
    {
      status: 200,
      description: "the explicit publication on the named rubric version",
      body: ExerciseRubricPublication,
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

export const studentExerciseRubricPublicationGet = defineRoute({
  id: "student.exercise-rubric-publication.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/rubric-publication",
  inventory: "app/api/works/[documentId]/rubric-publication/route.ts",
  access: "student_owner",
  summary:
    "Returns the latest explicitly published exercise rubric of the student's own work, or publication: null before any publication. A non-default rubric includes the immutable criteria of the version the teacher used, even after the assignment rubric changes. The default rubric is identified by version 0 and criteria: null. No private marks or notes are returned.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the latest public rubric feedback, if any",
      body: StudentExerciseRubricPublication,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherExerciseRubricDefinitionGet = defineRoute({
  id: "teacher.exercise-rubric-definition.get",
  method: "GET",
  path: "/api/v1/teacher/works/{documentId}/rubric-publication/definition",
  inventory: "app/api/teacher/works/[documentId]/rubric-publication/definition/route.ts",
  access: "course_teacher",
  summary:
    "Returns only the current rubric definition of the named practice work to its authorized course teacher, mentor, or seminar-group teacher. Version 0 with empty criteria identifies the default rubric. The institution and work relationship come from the session. No working marks, private notes, published feedback or grades are read.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the current exercise rubric definition",
      body: AssignmentRubricTeacher,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

// NF-N-OBRAZ-SRV (Ductus#2064): the published levels and justification of a graded (not
// practice) work, after its submission, without any grade, points or sum (PG-10). A
// publication is appended, never changed: a different content is a correction that names the
// publication it replaces, and the same content again is a retry that adds nothing. The
// teacher's private marks and notes (D-130) are never part of it; the justification is the
// teacher's own text. Publishing touches neither the submission nor the evidence. A practice
// work stays on teacher.exercise-rubric-publication.put. Every refusal of a teacher (another
// teacher, a co-mentor by work grant, an administrator, a student, an unknown work) is the same
// 403, so a work's existence is not revealed (C-23).

const PublicationId = Type.String({ pattern: UUID });

// OC-8, OC-133: a text for one criterion. "Not applicable" is one of these, so it always has its
// reason; a criterion without a text is not in the list.
export const CriterionExplanation = closed({
  criterionId: CriterionId,
  explanation: Type.String({ minLength: 1, maxLength: 2000 }),
  /** The criterion does not apply to this work; it then has no level. */
  notApplicable: Type.Boolean(),
});
export type CriterionExplanation = Static<typeof CriterionExplanation>;

export const AssessmentPublicationInput = closed({
  ...ExerciseRubricFields,
  criterionExplanations: Type.Optional(
    Type.Array(CriterionExplanation, {
      maxItems: RUBRIC_MAX_CRITERIA,
      description:
        "OC-8: the teacher's own text for single criteria, each criterion at most once; notApplicable true says the criterion does not apply to this work, and it must then have no level. The student reads it under the criterion. An empty list is the same as no field.",
    }),
  ),
  unassessedConfirmed: Type.Optional(
    Type.Boolean({
      description:
        "OC-8: false refuses with 422 a publication in which a criterion has neither a level nor notApplicable; true says the teacher left it out on purpose. Without the field nothing is checked. It is not part of the content a requestKey compares.",
    }),
  ),
  expectedSubmissionId: ExpectedShownSubmissionId,
  expectedPublicationId: Type.Optional(
    Type.Union([PublicationId, Type.Null()], {
      description:
        "ARH-S9b: the latest publication of the work the teacher was shown; null when there was none. A correction that would replace another one is 409 conflict and nothing is written. Without the field the publication is not compared.",
    }),
  ),
  requestKey: RequestKeyWithConflict,
});
export type AssessmentPublicationInput = Static<typeof AssessmentPublicationInput>;

export const AssessmentPublication = closed({
  id: PublicationId,
  ...ExerciseRubricFields,
  criterionExplanations: Type.Optional(
    Type.Array(CriterionExplanation, {
      minItems: 1,
      maxItems: RUBRIC_MAX_CRITERIA,
      description:
        "OC-8: the published texts for single criteria, in the rubric's order; absent when there are none.",
    }),
  ),
  /** The earlier publication of the same work this one corrects; null for the first one. */
  replaces: Type.Union([PublicationId, Type.Null()]),
  publishedAt: ExercisePublishedAt,
});
export type AssessmentPublication = Static<typeof AssessmentPublication>;

export const AssessmentDraftsInput = closed({
  requestKey: requestKeyAnswering(
    "409 conflict",
    "The same key with the same content writes nothing more and answers with the latest publication of each work. The content includes the caller's own marks at that moment, so a mark changed since then is other content.",
  ),
  rubricVersion: ExerciseRubricVersion,
  works: Type.Array(closed({ documentId: WorkId, feedback: Note }), { minItems: 1, maxItems: 50 }),
  expectedSubmissionIds: Type.Optional(
    Type.Array(ShownSubmissionId, {
      minItems: 1,
      maxItems: 50,
      description:
        "ARH-C1: for each of works, in the same order and number, the live submission the teacher was shown, null when they were shown none. One work with another submission is 409 conflict for the whole call and nothing is written. Without the field nothing is compared.",
    }),
  ),
});
export type AssessmentDraftsInput = Static<typeof AssessmentDraftsInput>;

export const AssessmentDraftsPublished = closed({
  publications: Type.Array(
    closed({ documentId: WorkId, created: Type.Boolean(), publication: AssessmentPublication }),
    { minItems: 1, maxItems: 50 },
  ),
});
export type AssessmentDraftsPublished = Static<typeof AssessmentDraftsPublished>;

export const StudentAssessmentPublication = closed({
  publication: Type.Union([
    closed({
      ...AssessmentPublication.properties,
      // Null for version 0, whose six default criteria are part of the assignment-rubric contract.
      criteria: Type.Union([
        Type.Array(RubricCriterion, { minItems: 1, maxItems: RUBRIC_MAX_CRITERIA }),
        Type.Null(),
      ]),
    }),
    Type.Null(),
  ]),
});
export type StudentAssessmentPublication = Static<typeof StudentAssessmentPublication>;

const ASSESSMENT_PUBLISH_ERRORS = [
  ...MUTATION_GUARD,
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(404, "not_found"),
  error(409, "conflict"),
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(422, "invalid_input"),
  error(503, "unavailable"),
];

export const teacherAssessmentPublicationPost = defineRoute({
  id: "teacher.assessment-publication.post",
  method: "POST",
  path: "/api/v1/teacher/works/{documentId}/assessment-publication",
  inventory: "app/api/teacher/works/[documentId]/assessment-publication/route.ts",
  access: "course_teacher",
  summary:
    "The teacher of a submitted graded work publishes selected rubric levels and a justification to its student: exactly {rubricVersion, selectedLevels, feedback}, at most 16 KiB, application/json. rubricVersion must be the current rubric version of the assignment; each level is 0, 1 or 2, a position and never points; feedback is the teacher's own text of 1 to 2000 characters or null; at least one level or feedback. Answers the latest {id, rubricVersion, selectedLevels, feedback, replaces, publishedAt}: the same content as the latest publication adds nothing, a different one is a new correction whose replaces names the earlier one, which stays unchanged. A work not yet submitted and a stale rubric version are 409 conflict. Private marks and notes are never read. Another teacher, a co-mentor, an administrator, a student and an unknown or practice work are the same 403. No grade, points or sum; the submission and the evidence are not changed.",
  description:
    "The body also takes optional expectedSubmissionId, expectedPublicationId and requestKey (ARH-S9b). The same requestKey with the same content adds nothing, even after a later correction, and answers the publication of the first time; with other content it is 409. expectedPublicationId refuses with 409 a correction of a publication the teacher was not shown, with or without a key. OC-8: optional criterionExplanations (a text for single criteria, or that a criterion does not apply) and unassessedConfirmed; explanations alone, without a level and feedback, are a publication too. All texts together have to fit into the 16 KiB of the body. A later publication without them is a correction that has none.",
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 16 * 1024,
    body: AssessmentPublicationInput,
  },
  responses: [
    {
      status: 200,
      description: "the latest publication of the work",
      body: AssessmentPublication,
      headers: ["cache-control"],
    },
  ],
  errors: ASSESSMENT_PUBLISH_ERRORS,
});

export const teacherAssessmentPublicationsPost = defineRoute({
  id: "teacher.assessment-publications.post",
  method: "POST",
  path: "/api/v1/teacher/assignments/{assignmentId}/assessment-publications",
  inventory: "app/api/teacher/assignments/[assignmentId]/assessment-publications/route.ts",
  access: "course_teacher",
  summary:
    "The teacher publishes the prepared drafts of several submitted works of one graded assignment at once, all or none: exactly {rubricVersion, works: [{documentId, feedback}]}, 1 to 50 distinct works, at most 128 KiB, application/json. The levels of each draft are the caller's own marks of that rubric version (teacher.work-rubric-mark.put), never their private notes; feedback is the justification of that work or null. Answers {publications: [{documentId, created, publication}]} in the order sent; the same drafts again add nothing (created false), so a retry is safe. A work of another assignment or one the caller may not publish is 403 for the whole call; a work not submitted or a stale rubric version is 409; a draft with neither a level nor feedback is 422. No grade, points or sum; the submissions and the evidence are not changed.",
  request: {
    params: closed({ assignmentId: Type.String({ pattern: UUID }) }),
    contentType: "application/json",
    maxBodyBytes: 128 * 1024,
    body: AssessmentDraftsInput,
  },
  responses: [
    {
      status: 200,
      description: "the latest publication of each work, in the order sent",
      body: AssessmentDraftsPublished,
      headers: ["cache-control"],
    },
  ],
  errors: ASSESSMENT_PUBLISH_ERRORS,
});

export const studentAssessmentPublicationGet = defineRoute({
  id: "student.assessment-publication.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/assessment-publication",
  inventory: "app/api/works/[documentId]/assessment-publication/route.ts",
  access: "student_owner",
  summary:
    "The student's own graded work: the latest published rubric levels and justification, {publication: {id, rubricVersion, selectedLevels, feedback, replaces, publishedAt, criteria}}, or publication: null before the first publication. replaces is set when the publication corrects an earlier one. criteria are the immutable criteria of the version the teacher used, null for the default version 0. No grade, points, private marks, notes or author. Another student, a teacher, a practice work, an unknown and a malformed id all read the same 404.",
  description:
    "OC-8: criterionExplanations, when present, has the teacher's published text for single criteria; notApplicable true means the criterion does not apply to this work. A criterion with neither a level nor notApplicable was not assessed; it is never the lowest level.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the latest publication, if any",
      body: StudentAssessmentPublication,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

// NF-N-OCJENA-SRV (Ductus#2064): the working grade of a submitted graded work. It is never the
// official or final grade: the official grade is entered in ISVU (Daniel 6 Dec 2026, PG-10), so
// every answer carries official: false. The value is one grade of the course's grade scale (the
// course passing rules, teacher.course-passing-rules.put), or 1 to 5 while the course states
// none; only the teacher's explicit value is stored, never one computed from the rubric, the
// levels or the evidence. Append-only: every change is a new entry with its author, time, old and
// new value and reason. The student sees a grade only after its publication, which goes together
// with the published justification (teacher.assessment-publication.post) and names it. No sum,
// average, ranking or sanction. Every refusal of a teacher is the same 403 (as the
// justification); every refusal of a read is the same 404, so a work's existence is not revealed.

export const GradeValue = Type.Union([
  Type.Literal("1"),
  Type.Literal("2"),
  Type.Literal("3"),
  Type.Literal("4"),
  Type.Literal("5"),
  Type.Literal("pass"),
  Type.Literal("fail"),
]);
const NotOfficial = Type.Literal(false);
const GRADE_HISTORY_MAX = 100;
// OCJ-BODOVI-SRV (Ductus#2071): points next to the working grade, as the teacher writes them.
/**
 * Points the teacher wrote next to the grade: value of max, each 0 to 1000 with at most one
 * decimal (another is 422), value never above max and max above 0. Never computed from the
 * rubric, the levels, the evidence or the process; no sum, average or rank is made of them.
 */
// The bounds are checked by the route (422), as course-syllabus hours: the generated validator
// does not bound a number inside a nested object.
export const WorkPoints = closed({
  value: Type.Number({ description: "0 to 1000, at most one decimal, never above max" }),
  max: Type.Number({ description: "above 0 to 1000, at most one decimal" }),
});
export type WorkPoints = Static<typeof WorkPoints>;
const EntryPoints = Type.Optional(
  Type.Union([WorkPoints, Type.Null()], {
    description: "The points of this entry; null when the teacher wrote none.",
  }),
);
const EntryPreviousPoints = Type.Optional(
  Type.Union([WorkPoints, Type.Null()], {
    description:
      "The points of the entry before this one; null when it had none or for the first one.",
  }),
);

// OC-7 (Ductus#2094): the version of the assignment's rubric a grade was given by.
const EntryRubricVersion = Type.Optional(
  Type.Union([ExerciseRubricVersion, Type.Null()], {
    description:
      "OC-7: the rubric version in force when this value was written; 0 is the default rubric. null is not recorded: a grade written before versions were kept, never filled in later.",
  }),
);

export const WorkGradeInput = closed({
  grade: GradeValue,
  /** The teacher's own reason; needed for a change of the value, optional for the first grade. */
  reason: Note,
  /** True shows the grade to the student; it needs a published justification of the work. */
  publish: Type.Boolean(),
  /** The points; null removes them, and without the field the points of the latest entry stay. */
  points: Type.Optional(
    Type.Union([WorkPoints, Type.Null()], {
      description:
        "OCJ-BODOVI-SRV: the points next to the grade, or null for none. Without the field the points of the latest entry stay. The first points need no reason; a change or removal of points needs one, as a change of the grade.",
    }),
  ),
  expectedSubmissionId: ExpectedSubmissionId,
  expectedNoSubmission: Type.Optional(
    Type.Literal(true, {
      description:
        "ARH-C1: the teacher was shown no submission. The answer is then always 409 conflict and nothing is written: the work has a submission the teacher has not seen, or none to grade. Together with expectedSubmissionId it is 422 invalid_input. Without the field nothing is compared.",
    }),
  ),
  requestKey: RequestKey,
  rubricVersion: Type.Optional(
    Type.Integer({
      minimum: 0,
      maximum: 2_147_483_647,
      description:
        "OC-7: the rubric version the teacher was shown (teacher.assignment-rubric.get; 0 without an own rubric). Another one than the one in force is 409 conflict and nothing is written. The same grade under a newer version is then a new entry and needs no reason. Without the field a new value records the version in force, which does not prove what the teacher was shown, and a value already written keeps its own version, also when it is published.",
    }),
  ),
});
export type WorkGradeInput = Static<typeof WorkGradeInput>;

export const WorkGradeEntry = closed({
  id: PublicationId,
  grade: GradeValue,
  /** The grade of the entry before this one; null for the first one. */
  previousGrade: Type.Union([GradeValue, Type.Null()]),
  reason: Note,
  published: Type.Boolean(),
  /** The justification the grade was published with; null for an unpublished entry. */
  justificationId: Type.Union([PublicationId, Type.Null()]),
  /** Who wrote the entry: a teacher of the work. */
  authorId: Type.String({ pattern: UUID }),
  recordedAt: ExercisePublishedAt,
  points: EntryPoints,
  previousPoints: EntryPreviousPoints,
  rubricVersion: EntryRubricVersion,
  justificationRubricVersion: Type.Optional(
    Type.Union([ExerciseRubricVersion, Type.Null()], {
      description:
        "OC-7: the rubric version of the justification the entry was published with, which may differ from rubricVersion; null for an unpublished entry.",
    }),
  ),
});
export type WorkGradeEntry = Static<typeof WorkGradeEntry>;

export const TeacherWorkGrade = closed({
  official: NotOfficial,
  /** The latest entry, published or not; null before the first grade. */
  current: Type.Union([WorkGradeEntry, Type.Null()]),
  /** The latest published entry, the one the student sees; null before the first publication. */
  shown: Type.Union([WorkGradeEntry, Type.Null()]),
  /** Every entry, oldest first. */
  history: Type.Array(WorkGradeEntry, { maxItems: GRADE_HISTORY_MAX }),
});
export type TeacherWorkGrade = Static<typeof TeacherWorkGrade>;

export const StudentWorkGradeEntry = closed({
  id: PublicationId,
  grade: GradeValue,
  /** The grade published before this one; null for the first publication. */
  previousGrade: Type.Union([GradeValue, Type.Null()]),
  reason: Note,
  justificationId: PublicationId,
  publishedAt: ExercisePublishedAt,
  points: EntryPoints,
  /** The points published before these; null for the first publication or none. */
  previousPoints: EntryPreviousPoints,
  rubricVersion: EntryRubricVersion,
  justificationRubricVersion: Type.Optional(ExerciseRubricVersion),
});
export type StudentWorkGradeEntry = Static<typeof StudentWorkGradeEntry>;

export const StudentWorkGrade = closed({
  official: NotOfficial,
  /** The latest published grade; null before the first publication. */
  grade: Type.Union([StudentWorkGradeEntry, Type.Null()]),
  /** The published entries only, oldest first. */
  history: Type.Array(StudentWorkGradeEntry, { maxItems: GRADE_HISTORY_MAX }),
});
export type StudentWorkGrade = Static<typeof StudentWorkGrade>;

export const teacherWorkGradeGet = defineRoute({
  id: "teacher.work-grade.get",
  method: "GET",
  path: "/api/v1/teacher/works/{documentId}/grade",
  inventory: "app/api/teacher/works/[documentId]/grade/route.ts",
  access: "course_teacher",
  summary:
    "The working grade of a graded work and its whole history, for a teacher of the work: {official: false, current, shown, history}. Not the official grade, which is entered in ISVU. history has every entry oldest first, {id, grade, previousGrade, reason, published, justificationId, authorId, recordedAt}; current is the latest entry and shown the latest published one, the grade the student sees, each null before any. The student, another teacher, a co-mentor, an administrator, a practice work, an unknown and a malformed id all read the same 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the working grade and its history",
      body: TeacherWorkGrade,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherWorkGradePut = defineRoute({
  id: "teacher.work-grade.put",
  method: "PUT",
  path: "/api/v1/teacher/works/{documentId}/grade",
  inventory: "app/api/teacher/works/[documentId]/grade/route.ts",
  access: "course_teacher",
  summary:
    'A teacher of a submitted graded work sets its working grade and, if asked, publishes it: exactly {grade, reason, publish}, at most 8 KiB, application/json. grade is one grade of the course\'s grade scale ("1" to "5", or "pass" and "fail"), or "1" to "5" while the course states none; another value is 422. reason is the teacher\'s own text of 1 to 2000 characters or null, and is needed (422 without it) for a change of the value and for publishing a grade other than the one the student sees. publish true shows the grade to the student and needs a published justification of the work (409 conflict without one). The same grade again, without a publication or with one already made, adds nothing. Every change is a new history entry; none is ever changed. Answers the grade and its history as teacher.work-grade.get, with official: false: the official grade is entered in ISVU. A work not yet submitted is 409. Another teacher, a co-mentor, an administrator, a student and an unknown or practice work are the same 403. The grade is never computed from the rubric or the evidence, and neither is changed.',
  request: {
    params: closed({ documentId: WorkId }),
    contentType: "application/json",
    maxBodyBytes: 8 * 1024,
    body: WorkGradeInput,
  },
  responses: [
    {
      status: 200,
      description: "the working grade and its history after the call",
      body: TeacherWorkGrade,
      headers: ["cache-control"],
    },
  ],
  errors: ASSESSMENT_PUBLISH_ERRORS,
});

export const studentWorkGradeGet = defineRoute({
  id: "student.work-grade.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/grade",
  inventory: "app/api/works/[documentId]/grade/route.ts",
  access: "student_owner",
  summary:
    "The student's own graded work: {official: false, grade, history}, the published working grade only. Not the official grade, which is entered in ISVU. grade is the latest published entry {id, grade, previousGrade, reason, justificationId, publishedAt}, or null before the first publication; history has the published entries oldest first, each with the grade published before it and the reason. An unpublished draft and the author are never shown. Another student, a teacher, an administrator, a practice work, an unknown and a malformed id all read the same 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the published grade, if any",
      body: StudentWorkGrade,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

// SRV-OCJENE-KOLEGIJ-POPIS (Ductus#2077): the working grades already written in one course, for the
// teacher's ISVU screen and its download, without one call per work. Only a list of what
// teacher.work-grade.put stored: the latest entry of each work, never a grade the server works out,
// and no sum, average, distribution or order by grade. A row is a grade next to a name, so an
// assignment graded anonymously is left out until its names are revealed, and is named in
// anonymousAssignmentIds so that a client never shows an incomplete list as a complete one.
const CourseUuid = Type.String({ pattern: UUID });
const StudentName = Type.String({ minLength: 1, maxLength: 255 });
export const CourseWorkGrade = Type.Union(
  (
    [
      { givenName: StudentName, familyName: StudentName },
      { givenName: Type.Null(), familyName: Type.Null() },
    ] as const
  ).map((names) =>
    closed({
      assignmentId: CourseUuid,
      /** The current title; null for a seminar group teacher, who may not read the assignment. */
      assignmentTitle: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
      documentId: WorkId,
      studentId: CourseUuid,
      ...names,
      groupName: Type.Union([Type.String({ minLength: 1 }), Type.Null()]),
      /** The latest entry, published or not, as current of teacher.work-grade.get. */
      grade: GradeValue,
      points: Type.Union([WorkPoints, Type.Null()]),
      /** Whether that latest entry is the one the student sees. */
      published: Type.Boolean(),
      recordedAt: ExercisePublishedAt,
    }),
  ),
);
export type CourseWorkGrade = Static<typeof CourseWorkGrade>;

export const CourseWorkGrades = closed({
  official: NotOfficial,
  grades: Type.Array(CourseWorkGrade),
  /** The assignments left out because their names are hidden (teacher.anonymous-grading.get). */
  anonymousAssignmentIds: Type.Array(CourseUuid),
});
export type CourseWorkGrades = Static<typeof CourseWorkGrades>;

export const teacherCourseWorkGradesGet = defineRoute({
  id: "teacher.course-work-grades.get",
  method: "GET",
  path: "/api/v1/teacher/courses/{courseId}/work-grades",
  inventory: "app/api/teacher/courses/[courseId]/work-grades/route.ts",
  access: "course_teacher",
  summary:
    "The working grades already written in one course, for its teacher: {official: false, grades, anonymousAssignmentIds}. Not the official grades, which are entered in ISVU, and nothing is sent there by this read. One row per graded work, {assignmentId, assignmentTitle, documentId, studentId, givenName, familyName, groupName, grade, points, published, recordedAt}, with the latest entry of teacher.work-grade.get; a work without a grade has no row. published false is a grade the student does not see. Ordered by the family name, the given name (Croatian collation), the student and the assignment, never by grade; no sum, average or distribution. A course teacher reads the course and a seminar group teacher the own groups, with assignmentTitle null; a work the teacher may not open and a student who left the course have no row. An assignment graded anonymously has no row until its names are revealed and is listed in anonymousAssignmentIds. The teacher of another course, a student, an administrator, another institution, an unknown and a malformed course id all read the same 404. No query parameter is read.",
  request: { params: closed({ courseId: Type.String({ minLength: 1 }) }) },
  responses: [
    {
      status: 200,
      description: "the working grades of the course, possibly none",
      body: CourseWorkGrades,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const workRubricRoutes = [
  teacherWorkRubricGet,
  teacherWorkRubricMarkPut,
  teacherWorkRubricMarkForSubmissionPut,
  teacherWorkRubricMarkForDraftPut,
  teacherExerciseRubricPublicationPut,
  studentExerciseRubricPublicationGet,
  teacherExerciseRubricDefinitionGet,
  teacherAssessmentPublicationPost,
  teacherAssessmentPublicationsPost,
  studentAssessmentPublicationGet,
  teacherWorkGradeGet,
  teacherWorkGradePut,
  studentWorkGradeGet,
  teacherCourseWorkGradesGet,
] as const;
