import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

// KOL-SRV-MODEL (Ductus#2064; Daniel 6 Dec 2026, "Stranica kolegija", variant b; fields of the
// Design Studio draft, c.7464143671): the course page of a student. Migration 20261221720000,
// reader institution.course_page. Three parts: the header (the course and its metadata), the
// caller's own assignments of the course (the rows of student.my-assignments.get) and "Kako se
// polaže" (the rules, or null while the course has none).
//
// Every field the source does not state is null; nothing has a default. Only a student with an
// open membership of the course reads it; a teacher, another student, a course of another
// institution, an unknown and a malformed id all read the same 404 (C-23). Writing the rules is
// KOL-SRV-PRAVILA, not here.

const LowerUuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
/** ISO 8601 UTC (Date.toISOString). */
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });
const CalendarDate = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" });
const Label = Type.String({ minLength: 1, maxLength: 200 });
const RuleText = Type.String({ minLength: 1, maxLength: 2000 });
const Link = Type.String({ pattern: "^https://\\S+$", maxLength: 2000 });
const nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);
const oneOf = (values: readonly string[]) => Type.Union(values.map((value) => Type.Literal(value)));

/** A threshold: a number with its unit; percent is at most 100. */
const Threshold = closed({
  value: Type.Number({ minimum: 0 }),
  unit: oneOf(["points", "percent"]),
});

const CourseHeader = closed({
  courseId: LowerUuid,
  name: Label,
  /** The academic year, as `2026/2027`. */
  academicYear: Type.String({ pattern: "^\\d{4}/\\d{4}$" }),
  /** ECTS credits, possibly with one decimal (16.5). */
  ects: nullable(Type.Number({ exclusiveMinimum: 0, maximum: 120 })),
  /** full_year: taught over both semesters. */
  semester: nullable(oneOf(["winter", "summer", "full_year"])),
  status: nullable(oneOf(["mandatory", "elective"])),
  /** The holder's display name only, as the source states it. */
  holder: nullable(Label),
  /**
   * Hours per form of teaching in the source's order (P, S, V and any other form it names:
   * A, L, K, TJ, field work, clinical exercises); [] when the source states none.
   */
  hours: Type.Array(
    closed({
      form: Type.String({ minLength: 1, maxLength: 40 }),
      hours: nullable(Type.Number({ minimum: 0, maximum: 2000 })),
    }),
    { maxItems: 20 },
  ),
  links: closed({
    /** Izvedbeni plan. */
    syllabus: nullable(Link),
    merlin: nullable(Link),
    studomat: nullable(Link),
    /** The faculty's exam terms. */
    examTerms: nullable(Link),
  }),
  /** Where the metadata came from: the public ISVU pages or the teacher. */
  source: nullable(oneOf(["isvu_public", "teacher"])),
  /** When the metadata was taken from the source. */
  retrievedAt: nullable(Instant),
});

/** One of the caller's assignments of the course, as in student.my-assignments.get. */
const CourseAssignment = closed({
  assignmentId: LowerUuid,
  title: Type.String({ minLength: 1 }),
  courseId: LowerUuid,
  courseName: Type.String({ minLength: 1 }),
  opensAt: Instant,
  dueAt: Instant,
  workState: oneOf(["not_started", "in_progress", "submitted", "returned"]),
});

const PassingElement = closed({
  name: nullable(Label),
  points: nullable(Type.Number({ minimum: 0 })),
  sharePercent: nullable(Type.Number({ minimum: 0, maximum: 100 })),
  threshold: nullable(Threshold),
  /** The week of the semester in which it takes place. */
  week: nullable(Type.Integer({ minimum: 1, maximum: 60 })),
  /** The date on which it takes place. */
  date: nullable(CalendarDate),
});

export const PassingRules = closed({
  /** The parts of how the course is passed, in the order the teacher entered them; possibly none. */
  elements: Type.Array(PassingElement, { maxItems: 50 }),
  /** The threshold for passing in total. */
  passThreshold: nullable(Threshold),
  signatureCondition: nullable(RuleText),
  examCondition: nullable(RuleText),
  /** How long a passed part stays valid. */
  partialValidity: nullable(RuleText),
  /**
   * The grade scale, grade 5 down to 1, then pass and fail: the least points for each grade, or
   * only pass and fail; [] when the course states none.
   */
  gradeScale: Type.Array(
    closed({
      grade: oneOf(["5", "4", "3", "2", "1", "pass", "fail"]),
      minPoints: nullable(Type.Number({ minimum: 0 })),
    }),
    { maxItems: 7 },
  ),
  /** Who entered the rules, as a role, never a person. */
  enteredByRole: nullable(oneOf(["holder", "teacher"])),
  enteredAt: nullable(Instant),
});

export const studentCourseGet = defineRoute({
  id: "student.course.get",
  method: "GET",
  path: "/api/v1/student/courses/{courseId}",
  inventory: "app/api/student/courses/[courseId]/route.ts",
  access: "student_enrolled",
  summary:
    "The course page of a course the caller is an open student member of: the header (name, academic year and the metadata: ECTS, semester, mandatory or elective, holder's display name, hours per form of teaching, links, source and when it was taken), the caller's own assignments of the course (the rows and order of student.my-assignments.get) and how the course is passed (the rules, or null while the course has none). Every field the source does not state is null; nothing has a default. A teacher, another student, a course of another institution, an unknown and a malformed id return the same 404. The session alone sets the caller and institution.",
  request: { params: closed({ courseId: Type.String({ minLength: 1 }) }) },
  responses: [
    {
      status: 200,
      description: "the course page",
      headers: ["cache-control"],
      body: closed({
        course: CourseHeader,
        assignments: Type.Array(CourseAssignment),
        passingRules: nullable(PassingRules),
      }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const studentCoursePageRoutes = [studentCourseGet] as const;
