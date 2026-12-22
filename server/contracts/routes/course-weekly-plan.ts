import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";
import { RequestKeyWithoutConflict } from "./request-key.ts";

// NF-KOL-TJEDNI-SRV kol-tjedni-plan-srv (Ductus#2064; Daniel 7 Dec 2026, through Design Studio):
// the weekly plan of a course. Week by week the teacher uploads the presentations and the
// literature and links the course's assignments for the week's seminar; the students of the
// course read the plan and download its files. Migration 20261221940000.
//
// Reading: an open student member of the course (student route), its open holder or a member of
// its teaching team (teacher route), within the caller's institution (C-23). Writing: the open
// holder or a teacher of the course itself; anyone else of the institution is 403, a course of
// another institution, an unknown and a malformed id 404. A student, another student and a course
// they are not in all read 404 on the student route.

export const COURSE_WEEK_MATERIAL_MAX_BYTES = 10 * 1024 * 1024;
const MAX_BASE64_LENGTH = 4 * Math.ceil(COURSE_WEEK_MATERIAL_MAX_BYTES / 3);
export const COURSE_WEEK_MATERIAL_MAX_BODY_BYTES = MAX_BASE64_LENGTH + 8192;

export const COURSE_WEEK_MATERIAL_TYPES = [
  "application/pdf",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
] as const;

const LowerUuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** ISO 8601 UTC (Date.toISOString). */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const CalendarDate = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" });
const Link = Type.String({ pattern: "^https://\\S+$", maxLength: 2000 });
const nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);
const oneOf = (values: readonly string[]) => Type.Union(values.map((value) => Type.Literal(value)));

// A text without NUL and without a lone surrogate (PostgreSQL refuses both); every other refused
// character is the database's 422.
const PLAIN_TEXT = `^(?:${CODE_POINT}|[^\\u0000\\uD800-\\uDFFF])+${END}`;
const LabelInput = Type.String({ minLength: 1, maxLength: 200, pattern: PLAIN_TEXT });
const NoteInput = Type.String({ minLength: 1, maxLength: 2000, pattern: PLAIN_TEXT });
const Kind = oneOf(["presentation", "literature"]);

/** A presentation or literature of a week: a stored file or an https link, never both. */
export const CourseWeekMaterial = closed({
  materialId: LowerUuid,
  kind: Kind,
  title: Type.String({ minLength: 1, maxLength: 200 }),
  /** The file's name as uploaded; null for a link. */
  fileName: nullable(Type.String({ minLength: 1, maxLength: 200 })),
  /** null for a link. */
  mediaType: nullable(oneOf(COURSE_WEEK_MATERIAL_TYPES)),
  byteSize: nullable(Type.Integer({ minimum: 1, maximum: COURSE_WEEK_MATERIAL_MAX_BYTES })),
  /** The link; null for a file (read it through course.weekly-plan-material.get). */
  url: nullable(Link),
  addedAt: Instant,
});

export const CourseWeek = closed({
  weekNumber: Type.Integer({ minimum: 1, maximum: 60 }),
  title: nullable(Type.String({ minLength: 1, maxLength: 200 })),
  /** The first day of the week, if the teacher stated it. */
  startsOn: nullable(CalendarDate),
  note: nullable(Type.String({ minLength: 1, maxLength: 2000 })),
  /** Oldest first, then by id; removed materials are not here. */
  materials: Type.Array(CourseWeekMaterial, { maxItems: 30 }),
  /** The assignments of the course for the week's seminar, by due time of the current version. */
  assignments: Type.Array(
    closed({
      assignmentId: LowerUuid,
      title: Type.String({ minLength: 1 }),
      dueAt: Instant,
    }),
    { maxItems: 20 },
  ),
});

/** The plan: only the weeks the teacher entered, by week number. */
export const CourseWeeklyPlan = closed({
  courseId: LowerUuid,
  weeks: Type.Array(CourseWeek, { maxItems: 60 }),
});

const CourseParams = closed({ courseId: Type.String({ minLength: 1 }) });
const WeekParams = closed({
  courseId: Type.String({ minLength: 1 }),
  weekNumber: Type.String({ pattern: "^[1-9][0-9]?$" }),
});
const MaterialParams = closed({
  courseId: Type.String({ minLength: 1 }),
  materialId: Type.String({ minLength: 1 }),
});

const TEACHER_PATH = "/api/v1/teacher/courses/{courseId}/weekly-plan";
const TEACHER_INVENTORY = "app/api/teacher/courses/[courseId]/weekly-plan/route.ts";
const TEACHER_READ_ERRORS = [
  error(401, "unauthorized"),
  error(403, "forbidden"),
  error(404, "not_found"),
  error(503, "unavailable"),
] as const;
const WRITE_ERRORS = [
  ...MUTATION_GUARD,
  ...TEACHER_READ_ERRORS,
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(422, "invalid_input"),
] as const;

export const teacherCourseWeeklyPlanGet = defineRoute({
  id: "teacher.course-weekly-plan.get",
  method: "GET",
  path: TEACHER_PATH,
  inventory: TEACHER_INVENTORY,
  access: "course_teacher",
  summary:
    "The open holder or a member of the teaching team of the course (a teacher of only a seminar group included) reads its weekly plan: the weeks entered, by week number, each with its title, first day, note, materials (presentations and literature, files or links) and the assignments of the course linked for the week's seminar. A student of the course, anyone else, a course of another institution, an unknown and a malformed id return 404; a cross-site request returns 403.",
  request: { params: CourseParams },
  responses: [
    {
      status: 200,
      description: "the weekly plan, possibly without weeks",
      headers: ["cache-control"],
      body: CourseWeeklyPlan,
    },
  ],
  errors: TEACHER_READ_ERRORS,
});

export const teacherCourseWeekPut = defineRoute({
  id: "teacher.course-week.put",
  method: "PUT",
  path: `${TEACHER_PATH}/weeks/{weekNumber}`,
  inventory: "app/api/teacher/courses/[courseId]/weekly-plan/weeks/[weekNumber]/route.ts",
  access: "course_teacher",
  summary:
    "The open holder or a teacher of the course writes one week (1 to 60) of its weekly plan: title, first day, note and the assignments linked for the week's seminar replace what the week had, all at once; the week is made when it is not there yet. Idempotent. Answers the whole plan. 422 when a linked assignment is not an assignment of this course, is named twice or more than 20 are named, a date is not a real date, or a text breaks its limit or holds control or invisible characters. Anyone else of the caller's institution returns 403; a course of another institution, an unknown and a malformed id, and a week number outside 1 to 60 return 404.",
  request: {
    params: WeekParams,
    contentType: "application/json",
    maxBodyBytes: 16_384,
    body: closed({
      title: nullable(LabelInput),
      startsOn: nullable(CalendarDate),
      note: nullable(NoteInput),
      assignmentIds: Type.Array(LowerUuid, { maxItems: 20 }),
    }),
  },
  responses: [
    { status: 200, description: "the weekly plan after the write", body: CourseWeeklyPlan },
  ],
  errors: WRITE_ERRORS,
});

export const teacherCourseWeekMaterialPost = defineRoute({
  id: "teacher.course-week-materials.post",
  method: "POST",
  path: `${TEACHER_PATH}/weeks/{weekNumber}/materials`,
  inventory: "app/api/teacher/courses/[courseId]/weekly-plan/weeks/[weekNumber]/materials/route.ts",
  access: "course_teacher",
  summary:
    "The open holder or a teacher of the course adds a presentation or literature to a week of its weekly plan: either a file (fileName and fileBase64, url null) or an https link (url, fileName and fileBase64 null). A file is a PDF (.pdf), a PowerPoint presentation (.pptx) or a Word document (.docx) of at most 10 MiB; the server recognises the type from the name and the bytes, which must agree. A week holds at most 30 materials, a course at most 300 MiB of files. The week is made when it is not there yet. Answers the whole plan. 422 for a type that is not recognised, a name and content that do not agree, a bound reached or a text that breaks its limit; 413 for a larger body. Anyone else of the caller's institution returns 403; a course of another institution, an unknown and a malformed id, and a week number outside 1 to 60 return 404.",
  request: {
    params: WeekParams,
    contentType: "application/json",
    maxBodyBytes: COURSE_WEEK_MATERIAL_MAX_BODY_BYTES,
    body: closed({
      kind: Kind,
      title: LabelInput,
      fileName: nullable(LabelInput),
      fileBase64: nullable(
        Type.String({
          minLength: 4,
          maxLength: MAX_BASE64_LENGTH,
          pattern: "^[A-Za-z0-9+/]+={0,2}(?![\\s\\S])",
        }),
      ),
      url: nullable(Link),
      requestKey: RequestKeyWithoutConflict,
    }),
  },
  responses: [
    { status: 200, description: "the weekly plan after the add", body: CourseWeeklyPlan },
  ],
  errors: WRITE_ERRORS,
});

export const teacherCourseWeekMaterialDelete = defineRoute({
  id: "teacher.course-week-materials.delete",
  method: "DELETE",
  path: `${TEACHER_PATH}/materials/{materialId}`,
  inventory: "app/api/teacher/courses/[courseId]/weekly-plan/materials/[materialId]/route.ts",
  access: "course_teacher",
  summary:
    "The open holder or a teacher of the course removes a material from its weekly plan; students no longer see or download it. Answers the whole plan. A material of another course, one already removed, an unknown and a malformed id return 404, as do a course of another institution and an unknown course; anyone else of the caller's institution returns 403.",
  request: { params: MaterialParams },
  responses: [
    { status: 200, description: "the weekly plan after the removal", body: CourseWeeklyPlan },
  ],
  errors: [...MUTATION_GUARD, ...TEACHER_READ_ERRORS],
});

export const studentCourseWeeklyPlanGet = defineRoute({
  id: "student.course-weekly-plan.get",
  method: "GET",
  path: "/api/v1/student/courses/{courseId}/weekly-plan",
  inventory: "app/api/student/courses/[courseId]/weekly-plan/route.ts",
  access: "student_enrolled",
  summary:
    "The weekly plan of a course the caller is an open student member of, as its teacher enters it: the weeks by week number, each with its title, first day, note, materials (files are downloaded through course.weekly-plan-material.get) and the assignments of the course for the week's seminar. A teacher, another student, a course of another institution, an unknown and a malformed id return the same 404. A cross-site request returns 403.",
  request: { params: CourseParams },
  responses: [
    {
      status: 200,
      description: "the weekly plan, possibly without weeks",
      headers: ["cache-control"],
      body: CourseWeeklyPlan,
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const courseWeeklyPlanMaterialGet = defineRoute({
  id: "course.weekly-plan-material.get",
  method: "GET",
  path: "/api/v1/courses/{courseId}/weekly-plan/materials/{materialId}",
  inventory: "app/api/courses/[courseId]/weekly-plan/materials/[materialId]/route.ts",
  access: "signed_in",
  summary:
    "Downloads the bytes of a file of the course's weekly plan, as uploaded, for an open student member of the course, its open holder or a member of its teaching team. A link, a removed material, a material of another course, an unknown and a malformed id, and a caller without a relation to the course all return 404. A cross-site request returns 403.",
  request: { params: MaterialParams },
  responses: [
    {
      status: 200,
      description: "the file's bytes",
      contentType: COURSE_WEEK_MATERIAL_TYPES,
      headers: ["content-disposition", "cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const courseWeeklyPlanRoutes = [
  teacherCourseWeeklyPlanGet,
  teacherCourseWeekPut,
  teacherCourseWeekMaterialPost,
  teacherCourseWeekMaterialDelete,
  studentCourseWeeklyPlanGet,
  courseWeeklyPlanMaterialGet,
] as const;
