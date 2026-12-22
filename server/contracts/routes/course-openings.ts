import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { AiLevelKey, MUTATION_GUARD } from "./shared.ts";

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
  aiLevelKey: Type.Optional(AiLevelKey),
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

// NF-A-NOVA-GODINA-SRV (Ductus#2064; orchestrator's decision c.7606102037): an administrator opens
// an academic year in two steps. The preview reads the courses of the year before (name, holder,
// groups, AI policy) with what confirming does to each, and the institution's settings and
// templates, which are versioned per institution and carry over unchanged; it writes nothing.
// Confirming creates the chosen courses through the existing admin_create_course and
// create_seminar_group, so nothing about students or works is copied and a course the new year
// already has (same name, case and runs of white space ignored) is not created again. Database:
// institution.admin_year_opening_preview (20261222100000).

/** The most courses one preview carries; a year before with more is 422. */
export const YEAR_OPENING_MAX_COURSES = 1000;
/** The most groups of one course a preview carries; a course with more is 422. */
export const YEAR_OPENING_MAX_GROUPS = 200;

/** A name as the database keeps a course's or a group's (institution.is_plain_label). */
const StoredLabel = Type.String({ minLength: 1, maxLength: 200 });
const WorkType = Type.Union([
  Type.Literal("short_paper"),
  Type.Literal("essay"),
  Type.Literal("seminar_paper"),
  Type.Literal("bachelor_thesis"),
  Type.Literal("master_thesis"),
  Type.Literal("specialist_thesis"),
  Type.Literal("doctoral_thesis"),
]);
const Version = Type.Integer({ minimum: 1 });
const VersionOfWorkType = closed({ workType: WorkType, version: Version });

/** The overview of opening a year, as institution.admin_year_opening_preview answers it. */
export const YearOpeningPreview = closed({
  academicYear: AcademicYear,
  sourceYear: AcademicYear,
  courses: Type.Array(
    closed({
      sourceCourseId: LowerUuid,
      name: StoredLabel,
      aiPolicy: AiPolicy,
      holderId: Type.Union([LowerUuid, Type.Null()]),
      groups: Type.Array(StoredLabel, { maxItems: YEAR_OPENING_MAX_GROUPS }),
      action: Type.Union([
        Type.Literal("create"),
        Type.Literal("exists"),
        Type.Literal("same_name"),
        Type.Literal("no_holder"),
      ]),
      courseId: Type.Union([LowerUuid, Type.Null()]),
    }),
    { maxItems: YEAR_OPENING_MAX_COURSES },
  ),
  /** The latest version of each; they carry over to the new year unchanged. */
  settings: closed({
    facultyRules: Type.Array(VersionOfWorkType, { maxItems: 7 }),
    milestoneTemplate: Type.Union([Version, Type.Null()]),
    workTemplates: Type.Array(VersionOfWorkType, { maxItems: 7 }),
  }),
});

export const YearOpeningPreviewInput = closed({ academicYear: AcademicYear });

export const adminYearOpeningPreviewPost = defineRoute({
  id: "institution.admin-year-opening-preview.post",
  method: "POST",
  path: "/api/v1/institution/admin/year-openings/preview",
  inventory: "app/api/institution/admin/year-openings/preview/route.ts",
  access: "institution_admin",
  summary:
    "A confirmed administrator previews the opening of an academic year of their institution, exactly {academicYear}, at most 1 KiB; a year that is not YYYY/YYYY+1 from 2000 is 422. Nothing is written. Every course of the year before (sourceYear), one merged away excepted, ordered by name (case and runs of white space ignored), with its name, AI policy, open holder, the names of its groups and what confirming does: exists (the new year already has a course of that name; courseId is it), same_name (an earlier row has that name), no_holder (no holder, or the holder is no longer a confirmed teacher) or create. Nothing about students, works, assignments, enrolment codes or group members is read. settings names the latest version of the institution's faculty rules and work templates of each kind of work and of its milestone template: they are the institution's, not the year's, and carry over unchanged. The same state answers the same preview. More than 1000 courses, or a course with more than 200 groups, is 422. Anyone who is not a confirmed administrator is 403.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: YearOpeningPreviewInput,
  },
  responses: [
    {
      status: 200,
      description: "the overview of differences",
      body: YearOpeningPreview,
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

export const YearOpeningInput = closed({
  academicYear: AcademicYear,
  /** The rows of the preview to confirm; the same id twice (in any case) is the route's 422. */
  sourceCourseIds: Type.Array(AnyCaseUuid, { minItems: 1, maxItems: YEAR_OPENING_MAX_COURSES }),
});

export const adminYearOpeningsPost = defineRoute({
  id: "institution.admin-year-openings.post",
  method: "POST",
  path: "/api/v1/institution/admin/year-openings",
  inventory: "app/api/institution/admin/year-openings/route.ts",
  access: "institution_admin",
  summary:
    "A confirmed administrator confirms the opening of an academic year of their institution for the courses they chose from its preview: {academicYear, sourceCourseIds 1..1000 distinct}, at most 64 KiB. In one transaction the preview is read again; each chosen course whose action is create is created in the new year with its name and AI policy, its holder as its first teacher and holder, and its groups by name, empty (institution.admin-courses.post does the same); one whose action is exists is answered with that course. Nothing about students, works, assignments or enrolment codes is copied. The answer pairs each chosen id with its course in the new year, in the order of the preview, so confirming again creates nothing and answers the same. A chosen id that is not a row of the preview (another institution's, another year's, merged away, unknown) is 404; a row whose action is same_name or no_holder is 409; either way nothing is written. Two confirmations of the same institution and year take turns. Anyone who is not a confirmed administrator is 403. Success follows the database commit.",
  request: {
    contentType: "application/json",
    maxBodyBytes: 65536,
    body: YearOpeningInput,
  },
  responses: [
    {
      status: 200,
      description: "each chosen course of the year before with its course in the new year",
      body: closed({
        academicYear: AcademicYear,
        courses: Type.Array(closed({ sourceCourseId: LowerUuid, courseId: LowerUuid }), {
          maxItems: YEAR_OPENING_MAX_COURSES,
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
    error(403, "forbidden"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

// ARH-D4 (plan ARHITEKTURA-ULOGA, decision O8): the institution's administrator hands a course of
// their institution over to any of its teachers (decision of the owner, 21. 12. 2026.). The old
// holder's teacher membership of the course and of its groups ends in the same transaction.
// Database: institution.hand_over_course (20261226490000). The holder to send as expected is the
// holder of institution.admin-courses.get; the teachers to choose from are those of
// institution.access-list.get.

export const CourseHandoverInput = closed({
  holderId: AnyCaseUuid,
  /** The holder the administrator was shown; null when the course had none. */
  expectedHolderId: Type.Union([AnyCaseUuid, Type.Null()]),
});

export const adminCourseHandoverPost = defineRoute({
  id: "institution.admin-course-handover.post",
  method: "POST",
  path: "/api/v1/institution/admin/courses/{courseId}/handover",
  inventory: "app/api/institution/admin/courses/[courseId]/handover/route.ts",
  access: "institution_admin",
  summary:
    "A confirmed administrator hands a course of their institution over to any teacher of the institution, exactly {holderId, expectedHolderId}, at most 1 KiB. expectedHolderId is the holder the administrator was shown, null when the course had none; when the course has another holder now, nothing is changed and the answer is 409, whatever holderId is. The new holder need not be on the course team, but must hold a teacher role in force and not be enrolled in the course as a student, nor be the administrator themself; a person of another institution, an unknown one and one without that role are the same 422. In one transaction the new holder becomes a teacher of the course and reaches its works, also those already started, but never a work they wrote as a student of the course nor the shared document of a team they are or were in; the old holder's teacher membership of the course and of its groups and their place as an assistant of it end; the handover is in the audit trail; the open students and both holders are notified (course_handover). When holderId already holds the course and is the expected holder, the answer is handedOver false and nothing is changed. A course of another institution, an unknown and a malformed id are the same 404. Anyone who is not a confirmed administrator is 403. Success follows the database commit.",
  request: {
    params: closed({ courseId: Type.String({ minLength: 1 }) }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: CourseHandoverInput,
  },
  responses: [
    {
      status: 200,
      description: "the course, its holder and whether it changed hands",
      body: closed({ courseId: LowerUuid, holderId: LowerUuid, handedOver: Type.Boolean() }),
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
  adminYearOpeningPreviewPost,
  adminYearOpeningsPost,
  adminCourseHandoverPost,
] as const;
