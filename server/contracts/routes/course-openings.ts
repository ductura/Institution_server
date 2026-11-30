import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// NAS-KOLEGIJ-SRV (Ductus#2063; owner decision of 30 Nov 2026): a teacher MAY open a course in
// their own institution, but only as a fallback. The main path stays: the course comes from ISVU
// or the institution's administrator opens it (institution.admin-courses.post). A course of the
// same institution, academic year and name (case and runs of white space ignored) is offered
// instead of a second one. Every opening is in the audit trail; the institution's administrator
// lists the opened courses and keeps or merges each. Database: institution.teacher_open_course,
// institution.admin_teacher_courses and institution.admin_resolve_teacher_course (20261221280000).

const END = "(?![\\s\\S])";
/** Lowercase UUID, as the server answers it. */
const LowerUuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** A UUID in any case, as a client may send it. */
const AnyCaseUuid = Type.String({
  pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$",
});
/** The course name as institution.courses.post takes it. */
const CourseName = Type.String({
  minLength: 1,
  maxLength: 160,
  pattern: `^(?!\\s)[\\s\\S]*(?<!\\s)${END}`,
});
const AcademicYear = Type.String({ pattern: `^[0-9]{4}/[0-9]{4}${END}` });
const AiPolicy = Type.Union([
  Type.Literal("prohibited"),
  Type.Literal("partially_allowed"),
  Type.Literal("encouraged"),
]);
/** An instant as the server writes it (Date.prototype.toISOString). */
const Instant = Type.String({
  pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$",
});
/** The enrolment code as institution.create_enrollment_code returns it. */
const EnrollmentCode = Type.String({ pattern: "^[0-9A-F]{4}(?:-[0-9A-F]{4}){3}$" });

/** The most opened courses one read returns, newest first. */
export const COURSE_OPENINGS_PAGE = 500;

export const CourseOpeningInput = closed({
  name: CourseName,
  academicYear: AcademicYear,
  aiPolicy: AiPolicy,
});

export const teacherCourseOpeningsPost = defineRoute({
  id: "teacher.course-openings.post",
  method: "POST",
  path: "/api/v1/teacher/course-openings",
  inventory: "app/api/teacher/course-openings/route.ts",
  access: "teacher",
  summary:
    "A fallback for a course ISVU did not assign or the administrator did not open: a confirmed teacher opens a course in their own institution, exactly {name, academicYear, aiPolicy}, at most 2 KiB, as institution.courses.post takes them. If the institution already has a course of that academic year whose name reads the same (case and runs of white space ignored, one merged away excepted), nothing is written and the answer is 200 with outcome existing, that course and whether the caller is already its member, so the client offers it instead. Otherwise the answer is 201 with outcome created: the caller is the course's first teacher and holder, the opening is in the audit trail for the institution's administrator, and an enrolment code valid for 30 days is returned once (it is stored only hashed). Anyone who is not a confirmed teacher is 403. Success follows the database commit.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 2048,
    body: CourseOpeningInput,
  },
  responses: [
    {
      status: 201,
      description: "the course opened, with its enrolment code",
      body: closed({
        outcome: Type.Literal("created"),
        courseId: LowerUuid,
        name: CourseName,
        academicYear: AcademicYear,
        enrollmentCode: EnrollmentCode,
        enrollmentCodeValidUntil: Instant,
      }),
      headers: ["cache-control"],
    },
    {
      status: 200,
      description: "an existing course of the same name and year, offered instead",
      body: closed({
        outcome: Type.Literal("existing"),
        courseId: LowerUuid,
        name: CourseName,
        academicYear: AcademicYear,
        isMember: Type.Boolean(),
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
    error(403, "forbidden"),
    error(503, "unavailable"),
  ],
});

const OpeningState = Type.Union([
  Type.Literal("pending"),
  Type.Literal("kept"),
  Type.Literal("merged"),
]);

export const adminCourseOpeningsGet = defineRoute({
  id: "institution.admin-course-openings.get",
  method: "GET",
  path: "/api/v1/institution/admin/course-openings",
  inventory: "app/api/institution/admin/course-openings/route.ts",
  access: "institution_admin",
  summary:
    "The courses teachers opened in the caller's institution (teacher.course-openings.post), newest first, at most 500 (truncated says more exist). Each has its name, academic year, AI policy, the id of the teacher who opened it and when, and its state: pending, kept (an administrator took it over) or merged (into mergedInto). While it is pending, similarCourseId is the oldest course of the same institution, year and name that no teacher opened, to merge it into, else null. Read only; a caller who is not a confirmed administrator is 403.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the opened courses, possibly none",
      body: closed({
        courses: Type.Array(
          closed({
            courseId: LowerUuid,
            name: CourseName,
            academicYear: AcademicYear,
            aiPolicy: AiPolicy,
            openedBy: LowerUuid,
            openedAt: Instant,
            state: OpeningState,
            resolvedAt: Type.Union([Instant, Type.Null()]),
            mergedInto: Type.Union([LowerUuid, Type.Null()]),
            similarCourseId: Type.Union([LowerUuid, Type.Null()]),
          }),
          { maxItems: COURSE_OPENINGS_PAGE },
        ),
        truncated: Type.Boolean(),
      }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

/** kept takes a null target, merged a course id; another pairing is the route's 422. */
export const CourseOpeningResolutionInput = closed({
  resolution: Type.Union([Type.Literal("kept"), Type.Literal("merged")]),
  targetCourseId: Type.Union([AnyCaseUuid, Type.Null()]),
});

export const adminCourseOpeningResolutionPost = defineRoute({
  id: "institution.admin-course-opening-resolution.post",
  method: "POST",
  path: "/api/v1/institution/admin/course-openings/{courseId}/resolution",
  inventory: "app/api/institution/admin/course-openings/[courseId]/resolution/route.ts",
  access: "institution_admin",
  summary:
    "A confirmed administrator resolves a course a teacher opened in their institution, at most 1 KiB: {resolution: kept, targetCourseId: null} takes it over as the institution's course; {resolution: merged, targetCourseId} merges it into another course of the institution and the same academic year that was not merged away itself. A merge moves every open member into the target in the same role (unless already a member there), closes the opened course's memberships and holder and revokes its enrolment code; a course that already has an assignment is not merged (409). The same resolution again answers the same; another one is 409. A course of another institution, one no teacher opened, an unknown and a malformed id are the same 404; an unusable target is 422. Every resolution is in the audit trail. Success follows the database commit.",
  request: {
    params: closed({ courseId: Type.String({ minLength: 1 }) }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: CourseOpeningResolutionInput,
  },
  responses: [
    {
      status: 200,
      description: "the course and its resolution",
      body: closed({
        courseId: LowerUuid,
        resolution: Type.Union([Type.Literal("kept"), Type.Literal("merged")]),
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
    error(403, "forbidden"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const courseOpeningRoutes = [
  teacherCourseOpeningsPost,
  adminCourseOpeningsGet,
  adminCourseOpeningResolutionPost,
] as const;
