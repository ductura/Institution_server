import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// SRV-V17-RUBRIC-DEF (Ductus#2055, val 17): the rubric of an assignment, defined by its teacher
// and read by its students before they submit. A list of 1 to 12 criteria, each with a title and
// three levels written in words from the lowest to the highest. Its teacher may add a scale (OC-4):
// a weight of a criterion and points of its levels, stored and shown as written; no sum, share,
// grade or rank is computed from them here. Its teacher may switch on a sum (OC-9, points-rule.ts). It is versioned by adding only, so a
// later mark that names a version keeps its meaning (SRV-V17-RUBRIC-LEVEL). It is separate from
// the six private working criteria of a mentor (teacher.working-criteria.*, SRV-1107), which no
// student reads. Identity and institution are never in the request: the session decides.

const UUID = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
const AssignmentId = Type.String({ pattern: UUID });

/** The most criteria of one rubric. */
export const RUBRIC_MAX_CRITERIA = 12;
/** The number of levels of every criterion. */
export const RUBRIC_LEVELS = 3;

export const RubricLevel = closed({
  label: Type.String({ minLength: 1, maxLength: 80 }),
  descriptor: Type.String({ maxLength: 400 }),
});
export type RubricLevel = Static<typeof RubricLevel>;

export const RubricCriterion = closed({
  /** Unique in the rubric; 1 to 32 characters of a-z, 0-9, "_" and "-". */
  id: Type.String({ pattern: "^[a-z0-9][a-z0-9_-]{0,31}$" }),
  title: Type.String({ minLength: 1, maxLength: 120 }),
  levels: Type.Array(RubricLevel, { minItems: RUBRIC_LEVELS, maxItems: RUBRIC_LEVELS }),
});
export type RubricCriterion = Static<typeof RubricCriterion>;

/** What the teacher reads and what a replacement answers: version 0 and no criteria while none is set. */
export const AssignmentRubricTeacher = closed({
  version: Type.Integer({ minimum: 0, maximum: 2_147_483_647 }),
  criteria: Type.Array(RubricCriterion, { maxItems: RUBRIC_MAX_CRITERIA }),
});
export type AssignmentRubricTeacher = Static<typeof AssignmentRubricTeacher>;

/** What the student reads: version 0 and the six default criteria while the teacher set none. */
export const AssignmentRubricStudent = closed({
  version: Type.Integer({ minimum: 0, maximum: 2_147_483_647 }),
  criteria: Type.Array(RubricCriterion, { minItems: 1, maxItems: RUBRIC_MAX_CRITERIA }),
});
export type AssignmentRubricStudent = Static<typeof AssignmentRubricStudent>;

// OC-4: the weight and points of one criterion, as the teacher writes them. The bounds are checked
// by the route (422), as WorkPoints: the generated validator does not bound a nested number.
export const RubricScaleEntry = closed({
  /** The id of a criterion of the same version. */
  id: Type.String({ pattern: "^[a-z0-9][a-z0-9_-]{0,31}$" }),
  weight: Type.Union([Type.Integer(), Type.Null()], {
    description: "1 to 100, as written; the weights need not make any total. null when none",
  }),
  points: Type.Union(
    [Type.Array(Type.Number(), { minItems: RUBRIC_LEVELS, maxItems: RUBRIC_LEVELS }), Type.Null()],
    {
      description:
        "One number per level in the order of the levels, each 0 to 1000 with at most one decimal; null when none",
    },
  ),
});
export type RubricScaleEntry = Static<typeof RubricScaleEntry>;

/** The scale of the latest version; version 0 while no rubric is set, no entries for a rubric of words. */
export const AssignmentRubricScale = closed({
  version: Type.Integer({ minimum: 0, maximum: 2_147_483_647 }),
  scale: Type.Array(RubricScaleEntry, { maxItems: RUBRIC_MAX_CRITERIA }),
});
export type AssignmentRubricScale = Static<typeof AssignmentRubricScale>;

export const AssignmentRubricInput = closed({
  /** The latest version the teacher saw; 0 when there was none. */
  expectedVersion: Type.Integer({ minimum: 0, maximum: 2_147_483_646 }),
  criteria: Type.Array(RubricCriterion, { minItems: 1, maxItems: RUBRIC_MAX_CRITERIA }),
  /** OC-4: left out, the criteria that stay keep theirs; an empty list makes a rubric of words. */
  scale: Type.Optional(
    Type.Array(RubricScaleEntry, {
      maxItems: RUBRIC_MAX_CRITERIA,
      description:
        "Weights and points beside the criteria, at most one entry per criterion of this body and never both null in one; left out, the criteria that stay keep theirs, and an empty list removes them. Stored as written, nothing is computed. Read with teacher.assignment-rubric-scale.get",
    }),
  ),
});
export type AssignmentRubricInput = Static<typeof AssignmentRubricInput>;

const params = closed({ assignmentId: AssignmentId });

export const teacherAssignmentRubricGet = defineRoute({
  id: "teacher.assignment-rubric.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/rubric",
  inventory: "app/api/teacher/assignments/[assignmentId]/rubric/route.ts",
  access: "course_teacher",
  summary:
    "The latest rubric of an assignment for a teacher of it: {version, criteria}, a criterion being {id, title, levels}, levels exactly three {label, descriptor} from the lowest to the highest. version 0 and no criteria while none is set (the form starts empty; the six default criteria are only what a student reads). Only a teacher of the assignment reads it: a student, a teacher of another course, another institution, an unknown and a malformed assignment id all read the same 404.",
  request: { params },
  responses: [
    {
      status: 200,
      description: "the latest rubric",
      body: AssignmentRubricTeacher,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherAssignmentRubricPut = defineRoute({
  id: "teacher.assignment-rubric.put",
  method: "PUT",
  path: "/api/v1/teacher/assignments/{assignmentId}/rubric",
  inventory: "app/api/teacher/assignments/[assignmentId]/rubric/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the assignment replaces its rubric with a new version: exactly {expectedVersion, criteria}, at most 32 KiB, sent as application/json. expectedVersion is the latest version the teacher saw (0 when none); another version added in between is 409 conflict. 1 to 12 criteria, each exactly {id, title, levels}: an id of 1 to 32 characters of a-z, 0-9, _ and -, unique in the list; a title of 1 to 120 characters; exactly three levels {label 1 to 80 characters, descriptor up to 400}; anything else, and any number, is 422 invalid_input. A stored version is never changed, so earlier versions stay as they were. The answer is the new {version, criteria}. A student, a teacher of another course, another institution and an unknown assignment are the same 404. The institution and the author come from the session, never from the body.",
  request: {
    params,
    contentType: "application/json",
    maxBodyBytes: 32768,
    body: AssignmentRubricInput,
  },
  responses: [
    {
      status: 200,
      description: "the new version",
      body: AssignmentRubricTeacher,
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
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const studentAssignmentRubricGet = defineRoute({
  id: "student.assignment-rubric.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/rubric",
  inventory: "app/api/student/assignments/[assignmentId]/rubric/route.ts",
  access: "student_enrolled",
  summary:
    "The rubric of an assignment the caller is enrolled in, before submitting: {version, criteria}. While the teacher set none the answer is version 0 and the six default criteria of the working criteria (topic, structure, sources, method, language, formatting), each with three levels; only in this version 0 are the titles and level labels message keys (workingCriteria.<id>, assignmentRubric.levelLow, levelMid, levelHigh) for the client to show, a stored rubric carries the teacher's own words. No mark, level chosen, number, sum or grade of any work is in it. A teacher, a student of another course, another institution, an unknown and a malformed assignment id all read the same 404.",
  request: { params },
  responses: [
    {
      status: 200,
      description: "the rubric, or the default criteria",
      body: AssignmentRubricStudent,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

const scaleResponse = [
  {
    status: 200,
    description: "the scale of the latest version",
    body: AssignmentRubricScale,
    headers: ["cache-control"],
  },
];

export const teacherAssignmentRubricScaleGet = defineRoute({
  id: "teacher.assignment-rubric-scale.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/rubric/scale",
  inventory: "app/api/teacher/assignments/[assignmentId]/rubric/scale/route.ts",
  access: "course_teacher",
  summary:
    "The weights and points of the latest rubric of an assignment for a teacher of it (OC-4): {version, scale}, an entry being {id, weight, points}, id the criterion, weight an integer or null, points three numbers in the order of the levels or null. A criterion without an entry has neither. version 0 and no entries while no rubric is set, no entries for a rubric of words. The numbers are what the teacher wrote: no sum, share, average or grade is in the answer or computed anywhere. Only a teacher of the assignment reads it: a student, a teacher of another course, another institution, an unknown and a malformed assignment id all read the same 404.",
  request: { params },
  responses: scaleResponse,
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const studentAssignmentRubricScaleGet = defineRoute({
  id: "student.assignment-rubric-scale.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/rubric/scale",
  inventory: "app/api/student/assignments/[assignmentId]/rubric/scale/route.ts",
  access: "student_enrolled",
  summary:
    "The weights and points of the latest rubric of an assignment the caller is enrolled in (OC-4), as teacher.assignment-rubric-scale.get answers them: what the teacher wrote beside each criterion, before submitting. No points won, no level chosen, no sum, share or grade of any work. version 0 and no entries while the teacher set no rubric. A teacher, a student of another course, another institution, an unknown and a malformed assignment id all read the same 404.",
  request: { params },
  responses: scaleResponse,
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

// RUBRIKA-STATISTIKA-SRV (Ductus#2074): counts per criterion of a teacher's own marks, and the record
// of a rubric changed after grading. Counts only: no mean, sum, share or rank, no student, no work.
const CriterionId = Type.String({ pattern: "^[a-z0-9][a-z0-9_-]{0,31}$" });
const Count = Type.Integer({ minimum: 0, maximum: 2_147_483_647 });
const Version = Type.Integer({ minimum: 0, maximum: 2_147_483_647 });

export const RubricCriterionStat = closed({
  criterionId: CriterionId,
  /** Works the caller marked at the lowest, the middle and the highest level of the criterion. */
  levelLow: Count,
  levelMiddle: Count,
  levelHigh: Count,
  /** Works the caller marked at any level (the sum of the three counts). */
  works: Count,
});
export const AssignmentRubricStats = closed({
  version: Version,
  criteria: Type.Array(RubricCriterionStat, { maxItems: RUBRIC_MAX_CRITERIA }),
});
export type AssignmentRubricStats = Static<typeof AssignmentRubricStats>;

const ChangeBase = {
  id: Type.String({ pattern: UUID }),
  fromVersion: Version,
  toVersion: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
  changedAt: Type.String({
    pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$",
  }),
  /** Ids of the criteria added, removed and reworded (the same id, another title or level). */
  added: Type.Array(CriterionId, { maxItems: 24 }),
  removed: Type.Array(CriterionId, { maxItems: 24 }),
  reworded: Type.Array(CriterionId, { maxItems: 24 }),
};
export const TeacherRubricChange = closed({
  ...ChangeBase,
  /** Marks moved to the new version, and marks of removed criteria that stayed on the old one. */
  carriedMarks: Count,
  droppedMarks: Count,
});
export const StudentRubricChange = closed(ChangeBase);
export const TeacherRubricChanges = closed({
  changes: Type.Array(TeacherRubricChange, { maxItems: 50 }),
});
export const StudentRubricChanges = closed({
  changes: Type.Array(StudentRubricChange, { maxItems: 50 }),
});

export const teacherAssignmentRubricStatsGet = defineRoute({
  id: "teacher.assignment-rubric-stats.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/rubric/stats",
  inventory: "app/api/teacher/assignments/[assignmentId]/rubric/stats/route.ts",
  access: "course_teacher",
  summary:
    "Statistics per criterion of the latest rubric of an assignment, of the caller's own marks only: for each criterion, in the rubric's order, how many works the caller marked at the lowest, the middle and the highest level (levelLow, levelMiddle, levelHigh) and at any level (works). Counts only: no mean, sum, share, grade or rank, no student, no work and no note; another teacher's marks are never counted. version 0 and the six default criteria while the teacher set no rubric. Only a teacher of the assignment reads it: a student, a teacher of another course, another institution, an unknown and a malformed assignment id all read the same 404.",
  request: { params },
  responses: [
    {
      status: 200,
      description: "counts per criterion",
      body: AssignmentRubricStats,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const teacherAssignmentRubricChangesGet = defineRoute({
  id: "teacher.assignment-rubric-changes.get",
  method: "GET",
  path: "/api/v1/teacher/assignments/{assignmentId}/rubric/changes",
  inventory: "app/api/teacher/assignments/[assignmentId]/rubric/changes/route.ts",
  access: "course_teacher",
  summary:
    "The record of the changes of the rubric of an assignment, newest first, at most 50: from and to version, when, the ids of the criteria added, removed and reworded, and how many marks the replacement carried to the new version (carriedMarks) and how many stayed on the old one because their criterion was removed (droppedMarks); both count the marks of every teacher of the assignment, not only the caller's. A replacement keeps every mark of a criterion that stays (teacher.assignment-rubric.put does it in one transaction) and tells the students whose work has a published assessment (notifications.rubric-changes.list.get). The record names no one. Only a teacher of the assignment reads it; a student of it and anyone else read the same 404.",
  request: { params },
  responses: [
    {
      status: 200,
      description: "the record of changes",
      body: TeacherRubricChanges,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const studentAssignmentRubricChangesGet = defineRoute({
  id: "student.assignment-rubric-changes.get",
  method: "GET",
  path: "/api/v1/student/assignments/{assignmentId}/rubric/changes",
  inventory: "app/api/student/assignments/[assignmentId]/rubric/changes/route.ts",
  access: "student_enrolled",
  summary:
    "The record of the changes of the rubric of an assignment the caller is enrolled in, newest first, at most 50: from and to version, when, and the ids of the criteria added, removed and reworded; the student reads the new criteria with student.assignment-rubric.get. No count of marks, no teacher, no mark of any work. A teacher, a student of another course, another institution, an unknown and a malformed assignment id all read the same 404.",
  request: { params },
  responses: [
    {
      status: 200,
      description: "the record of changes",
      body: StudentRubricChanges,
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const assignmentRubricRoutes = [
  teacherAssignmentRubricGet,
  teacherAssignmentRubricPut,
  studentAssignmentRubricGet,
  teacherAssignmentRubricScaleGet,
  studentAssignmentRubricScaleGet,
  teacherAssignmentRubricStatsGet,
  teacherAssignmentRubricChangesGet,
  studentAssignmentRubricChangesGet,
] as const;
