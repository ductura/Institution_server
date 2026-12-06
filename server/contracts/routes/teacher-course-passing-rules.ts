import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";
import { PassingRules } from "./student-course-page.ts";
import { CODE_POINT, END } from "./teacher.ts";

// KOL-SRV-PRAVILA (Ductus#2064 c.7464877770; Daniel 6 Dec 2026, "Stranica kolegija", variant b):
// the teacher reads and enters how the course is passed ("Kako se polaže"), the rules of
// KOL-SRV-MODEL that student.course.get shows. Migration 20261221750000:
// institution.course_rules_editor (the gate) and institution.set_course_passing_rules (the writer).
//
// Only the open holder of the course or a member of its teaching team, with a confirmed teacher
// role, within the caller's institution (C-23). Anyone else of the institution (a student, a
// teacher of only a seminar group of the course, a teacher of another course, an administrator)
// is 403; a course outside the institution, an
// unknown and a malformed id are 404. The PUT replaces the rules all at once and is idempotent:
// the same rules again change nothing, not even who entered them and when. Rules with nothing in
// them remove the rules (passingRules null).
//
// The limits of a text are counted in UTF-16 code units here (maxLength) and in characters in the
// database; the server keeps both, so what is written is always readable through both contracts.

const LowerUuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);
const oneOf = (values: readonly string[]) => Type.Union(values.map((value) => Type.Literal(value)));

// The bounds of a number are in its description, not its schema: the generated validators type a
// bounded number of a request body only as unknown. The route checks them before the database,
// and the database again (ZD422).
/** An amount of numeric(6,2). */
const Amount = Type.Number({ description: "0 to 9999.99, at most two decimals" });
const Share = Type.Number({ description: "a percent: 0 to 100, at most two decimals" });
const Unit = oneOf(["points", "percent"]);
// A text without NUL and without a lone surrogate, which PostgreSQL refuses in jsonb (22P05, 22P02),
// as server/contracts/routes/mentor-notes.ts; every other refused character is the database's 422.
const PLAIN_TEXT = `^(?:${CODE_POINT}|[^\\u0000\\uD800-\\uDFFF])+${END}`;
const RuleTextInput = Type.String({ minLength: 1, maxLength: 2000, pattern: PLAIN_TEXT });

const PassingElementInput = closed({
  name: nullable(Type.String({ minLength: 1, maxLength: 200, pattern: PLAIN_TEXT })),
  points: nullable(Amount),
  sharePercent: nullable(Share),
  /** The threshold of the element with its unit, both or neither, as the tables keep them. */
  threshold: nullable(Amount),
  thresholdUnit: nullable(Unit),
  week: nullable(Type.Integer({ minimum: 1, maximum: 60 })),
  date: nullable(Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" })),
});

/**
 * The rules as the teacher enters them; every member is required, unstated is null or []. A
 * threshold is a value and its unit side by side (the answer nests them as {value, unit}).
 */
export const PassingRulesInput = closed({
  elements: Type.Array(PassingElementInput, { maxItems: 50 }),
  passThreshold: nullable(Amount),
  passThresholdUnit: nullable(Unit),
  signatureCondition: nullable(RuleTextInput),
  examCondition: nullable(RuleTextInput),
  partialValidity: nullable(RuleTextInput),
  gradeScale: Type.Array(
    closed({
      grade: oneOf(["5", "4", "3", "2", "1", "pass", "fail"]),
      minPoints: nullable(Amount),
    }),
    { maxItems: 7 },
  ),
});

const Answer = closed({ courseId: LowerUuid, passingRules: nullable(PassingRules) });
const Params = closed({ courseId: Type.String({ minLength: 1 }) });
const PATH = "/api/v1/teacher/courses/{courseId}/passing-rules";
const INVENTORY = "app/api/teacher/courses/[courseId]/passing-rules/route.ts";

export const teacherCoursePassingRulesGet = defineRoute({
  id: "teacher.course-passing-rules.get",
  method: "GET",
  path: PATH,
  inventory: INVENTORY,
  access: "course_teacher",
  summary:
    "The holder or a member of the teaching team of the course reads how the course is passed, as student.course.get shows it, or null while the course has none. Anyone else of the caller's institution returns 403; a course of another institution, an unknown and a malformed id return 404. The session alone sets the caller and institution.",
  request: { params: Params },
  responses: [
    {
      status: 200,
      description: "the rules of the course",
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

export const teacherCoursePassingRulesPut = defineRoute({
  id: "teacher.course-passing-rules.put",
  method: "PUT",
  path: PATH,
  inventory: INVENTORY,
  access: "course_teacher",
  summary:
    "Only the holder or a member of the teaching team of the course replaces how the course is passed with exactly these rules and reads them back as GET does. Idempotent: the same rules again change nothing, not even who entered them (a role, never a person) and when. Rules with no element, no grade and every other member null remove the rules (null). 422 when the rules break one of theirs: a threshold and its unit both or neither; every share 0 to 100 and their sum at most 100 when every element states one; a threshold in points at most its element's points, the threshold for passing in points at most the sum of the points when every element states them; a percent at most 100; at most two decimals; a valid date; the grade scale rising, each grade once, grades 1 to 5 or pass and fail; a text within its limit in characters and in UTF-16 code units, without control or invisible characters. Anyone else of the caller's institution returns 403; a course of another institution, an unknown and a malformed id return 404.",
  request: {
    params: Params,
    contentType: "application/json",
    maxBodyBytes: 262_144,
    body: PassingRulesInput,
  },
  responses: [{ status: 200, description: "the rules in force", body: Answer }],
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

export const teacherCoursePassingRulesRoutes = [
  teacherCoursePassingRulesGet,
  teacherCoursePassingRulesPut,
] as const;
