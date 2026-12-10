import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";

// KOL-SILABUS-SRV (Ductus#2064, order "NALOG wnfkol-silabus-srv"): the syllabus of a course, its
// whole plan of teaching (learning outcomes, content by unit, a note on grading), not only
// the link links.syllabus of student.course.get. Migration 20261221920000: the table
// institution.course_syllabus, the reader institution.read_course_syllabus and the writer
// institution.set_course_syllabus.
//
// Source: the teacher enters it by hand (PUT). `source` also names 'isvu_public' for an import;
// nothing writes that yet, so an import is open. The structured rules of passing stay in
// student.course.get / teacher.course-passing-rules.*; the syllabus only carries a note on them.
//
// Reading (C-23): a student with an open membership of the course reads it; anyone else, a teacher
// included, another student, a course of another institution, an unknown and a malformed id read
// the same 404. The teacher's read and write are for the open holder or a member of the teaching
// team: anyone else of the caller's institution is 403, a course outside it is 404.

const LowerUuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

const Outcome = Type.String({ minLength: 1, maxLength: 500 });
const UnitTitle = Type.String({ minLength: 1, maxLength: 200 });
const LongText = Type.String({ minLength: 1, maxLength: 2000 });

const Unit = closed({
  title: UnitTitle,
  /** The week of the semester. */
  week: nullable(Type.Integer({ minimum: 1, maximum: 60 })),
  hours: nullable(Type.Number({ minimum: 0, maximum: 2000 })),
  description: nullable(LongText),
});

export const Syllabus = closed({
  summary: nullable(LongText),
  /** The learning outcomes in the order entered. */
  outcomes: Type.Array(Outcome, { maxItems: 30 }),
  /** The content by unit in the order entered. */
  units: Type.Array(Unit, { maxItems: 60 }),
  /** A note on grading; the rules themselves are "Kako se polaže". */
  gradingNote: nullable(LongText),
  source: Type.Union([Type.Literal("teacher"), Type.Literal("isvu_public")]),
  /** Who entered it, as a role, never a person. */
  enteredByRole: nullable(Type.Union([Type.Literal("holder"), Type.Literal("teacher")])),
  enteredAt: Instant,
});

// The bounds of a number are in its description, not its schema (generated validators type a bounded
// number of a request body as unknown); the route and the database check them (ZD422).
// A text without NUL and without a lone surrogate, which PostgreSQL refuses in jsonb.
const PLAIN_TEXT = `^(?:${CODE_POINT}|[^\\u0000\\uD800-\\uDFFF])+${END}`;
const text = (max: number) => Type.String({ minLength: 1, maxLength: max, pattern: PLAIN_TEXT });

export const SyllabusInput = closed({
  summary: nullable(text(2000)),
  outcomes: Type.Array(text(500), { maxItems: 30 }),
  units: Type.Array(
    closed({
      title: text(200),
      week: nullable(Type.Integer({ minimum: 1, maximum: 60 })),
      hours: nullable(Type.Number({ description: "0 to 2000, at most two decimals" })),
      description: nullable(text(2000)),
    }),
    { maxItems: 60 },
  ),
  gradingNote: nullable(text(2000)),
});

const Answer = closed({ courseId: LowerUuid, syllabus: nullable(Syllabus) });
const Params = closed({ courseId: Type.String({ minLength: 1 }) });
const TEACHER_PATH = "/api/v1/teacher/courses/{courseId}/syllabus";
const TEACHER_INVENTORY = "app/api/teacher/courses/[courseId]/syllabus/route.ts";

export const studentCourseSyllabusGet = defineRoute({
  id: "student.course-syllabus.get",
  method: "GET",
  path: "/api/v1/student/courses/{courseId}/syllabus",
  inventory: "app/api/student/courses/[courseId]/syllabus/route.ts",
  access: "student_enrolled",
  summary:
    "The syllabus of a course the caller is an open student member of: the summary, the learning outcomes, the content by unit (title, week, hours, description), a note on grading, where it came from (source) and who entered it (a role) and when; syllabus is null while the course has none. A teacher, another student, a course of another institution, an unknown and a malformed id return the same 404. The session alone sets the caller and institution.",
  request: { params: Params },
  responses: [
    {
      status: 200,
      description: "the syllabus of the course",
      headers: ["cache-control"],
      body: Answer,
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const teacherCourseSyllabusGet = defineRoute({
  id: "teacher.course-syllabus.get",
  method: "GET",
  path: TEACHER_PATH,
  inventory: TEACHER_INVENTORY,
  access: "course_teacher",
  summary:
    "The holder or a member of the teaching team of the course reads its syllabus as student.course-syllabus.get shows it, or null while the course has none. Anyone else of the caller's institution returns 403; a course of another institution, an unknown and a malformed id return 404. The session alone sets the caller and institution.",
  request: { params: Params },
  responses: [
    {
      status: 200,
      description: "the syllabus of the course",
      headers: ["cache-control"],
      body: Answer,
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const teacherCourseSyllabusPut = defineRoute({
  id: "teacher.course-syllabus.put",
  method: "PUT",
  path: TEACHER_PATH,
  inventory: TEACHER_INVENTORY,
  access: "course_teacher",
  summary:
    "Only the holder or a member of the teaching team of the course replaces its syllabus with exactly this one and reads it back as GET does. Idempotent: the same syllabus again changes nothing, not even who entered it (a role, never a person) and when. A syllabus with no outcome, no unit and summary and note null removes it (null). 422 when it breaks a limit: outcomes 1 to 500 and other texts 1 to 2000 UTF-16 code units, at most 30 outcomes and 60 units, a week 1 to 60, hours 0 to 2000 with at most two decimals, no control or invisible character. Anyone else of the caller's institution returns 403; a course of another institution, an unknown and a malformed id return 404.",
  request: {
    params: Params,
    contentType: "application/json",
    maxBodyBytes: 262_144,
    body: SyllabusInput,
  },
  responses: [{ status: 200, description: "the syllabus in force", body: Answer }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const courseSyllabusRoutes = [
  studentCourseSyllabusGet,
  teacherCourseSyllabusGet,
  teacherCourseSyllabusPut,
] as const;
