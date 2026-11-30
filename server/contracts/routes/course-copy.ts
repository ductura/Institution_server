import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// FUN-KOPIJA-SRV (kopija-kolegija-ruta): a teacher copies the assignments of one course they
// teach into another they teach, for example last year's course into this year's. Each copy is
// what teacher.assignment-copy.post makes (version 1, the rubric of the latest version and the
// milestones), with both dates moved by shiftDays calendar days in Europe/Zagreb. Database:
// institution.copy_course_assignments (20261221220000, FUN-KOPIJA-BAZA).

/** Lowercase UUID. */
const LowerUuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const AnyCaseUuid = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
});

/** The most assignments one course copy carries; a source with more is 422. */
export const COURSE_COPY_MAX_ASSIGNMENTS = 100;
/** The longest shift, in calendar days (two years and a leap day). */
export const COURSE_COPY_MAX_SHIFT_DAYS = 731;

/** The body of a course copy: the form's key, the target course and the shift. */
export const CourseAssignmentsCopyInput = closed({
  /** A UUID the client makes once per form; a repeat answers the same copies. */
  requestKey: AnyCaseUuid,
  /** The course the copies go to; the caller must teach it, and it is not the source. */
  targetCourseId: AnyCaseUuid,
  /** Calendar days (Europe/Zagreb) both dates and the milestones of each copy move by. */
  shiftDays: Type.Integer({ minimum: 0, maximum: COURSE_COPY_MAX_SHIFT_DAYS }),
});

export const teacherCourseAssignmentsCopyPost = defineRoute({
  id: "teacher.course-assignments-copy.post",
  method: "POST",
  path: "/api/v1/teacher/courses/{courseId}/assignments-copy",
  inventory: "app/api/teacher/courses/[courseId]/assignments-copy/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of two courses copies every assignment of the source course that is not a mentorship's into the target course: {requestKey, targetCourseId, shiftDays 0..731}, at most 1 KiB. Each copy is a new assignment (version 1) with the content of the source's current version, the rubric of its latest version and its milestones, with the opening, the deadline and the milestones moved by shiftDays calendar days in Europe/Zagreb; the sources are unchanged, and no submission, work or other row about a student is copied. The answer pairs each source id with its copy, ordered by deadline, title and id. The same key with the same arguments and sources answers the same pairs; otherwise it is 409. A course the caller does not teach, of another institution, an unknown and a malformed id are the same 404 (C-23). The same course twice, more than 100 assignments, a copy whose AI rule is wider than the target course allows, or a milestone moved outside its copy's dates is 422, and nothing is written. Success follows the database commit.",
  request: {
    params: closed({ courseId: Type.String({ minLength: 1 }) }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: CourseAssignmentsCopyInput,
  },
  responses: [
    {
      status: 201,
      description: "the copies, each with its source",
      body: closed({
        copies: Type.Array(closed({ sourceId: LowerUuid, id: LowerUuid }), {
          maxItems: COURSE_COPY_MAX_ASSIGNMENTS,
        }),
      }),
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
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const courseCopyRoutes = [teacherCourseAssignmentsCopyPost] as const;
