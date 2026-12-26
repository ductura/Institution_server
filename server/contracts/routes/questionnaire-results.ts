import { Type } from "@sinclair/typebox";

import { characters, closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// STE-UPI-1-SRV (docs/contracts/questionnaire-results-v1.md): a teacher of the course publishes the
// results of a closed questionnaire, once and for good; the students it was meant for then read
// them, only as totals. The least number of sheets is that of the export
// (QUESTIONNAIRE_EXPORT_MIN_RESPONSES, 5): below it nothing is published, and a question with fewer
// answers is shown without any number. No sheet, no person and no free text is in an answer here.
// Access comes only from the relation (C-23). Database: app.publish_questionnaire_results,
// app.student_questionnaire_results_list and app.student_questionnaire_results (20261228010000).

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});
const IdParams = closed({ id: Uuid });
const Day = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" });
const Count = Type.Integer({ minimum: 0, maximum: 2_147_483_647 });
/** The least number of answers with a number shown; the same as for the export. */
const Enough = Type.Integer({ minimum: 5, maximum: 2_147_483_647 });

const Published = closed({ id: Uuid, publishedOn: Day });
const ListItem = closed({
  id: Uuid,
  courseId: Uuid,
  title: characters(1, 200),
  publishedOn: Day,
});
const Question = closed({
  id: Uuid,
  order: Type.Integer({ minimum: 1, maximum: 40 }),
  kind: Type.Union([
    Type.Literal("single"),
    Type.Literal("multiple"),
    Type.Literal("scale"),
    Type.Literal("number"),
    Type.Literal("text"),
  ]),
  text: characters(1, 500),
  /** Null when fewer than 5 sheets answer the question; then the three below are null too. */
  answerCount: Type.Union([Enough, Type.Null()]),
  /** single and multiple: every option in the author's order. */
  options: Type.Union([
    Type.Array(
      closed({
        code: Type.String({ pattern: "^[a-z0-9][a-z0-9-]{0,39}$" }),
        label: characters(1, 120),
        count: Count,
      }),
      { minItems: 2, maxItems: 20 },
    ),
    Type.Null(),
  ]),
  /** scale: every step from the least to the greatest. */
  steps: Type.Union([
    Type.Array(closed({ value: Type.Integer({ minimum: 0, maximum: 10 }), count: Count }), {
      minItems: 2,
      maxItems: 11,
    }),
    Type.Null(),
  ]),
  /** scale and number: the mean, to two decimals. */
  mean: Type.Union([Type.Number(), Type.Null()]),
});
const Results = closed({
  id: Uuid,
  courseId: Uuid,
  title: characters(1, 200),
  publishedOn: Day,
  responseCount: Enough,
  questions: Type.Array(Question, { minItems: 1, maxItems: 40 }),
});

export const teacherQuestionnaireResultsPost = defineRoute({
  id: "teacher.questionnaire-results.post",
  method: "POST",
  path: "/api/v1/teacher/questionnaires/{id}/results",
  inventory: "app/api/teacher/questionnaires/[id]/results/route.ts",
  access: "course_teacher",
  summary:
    "A teacher of the course publishes the results of a closed questionnaire to the students it was meant for, no body. There is no way back; a repeat changes nothing and answers with the first day. A questionnaire that is a draft or open, and one with fewer than 5 sheets, is 409 conflict and is not published. The answer is {id, publishedOn}. A student, a teacher of another course, another institution, an unknown and a malformed id all read the same 404.",
  request: { params: IdParams },
  responses: [
    {
      status: 200,
      description: "the results are published",
      body: Published,
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(503, "unavailable"),
  ],
});

export const teacherQuestionnaireResultsGet = defineRoute({
  id: "teacher.questionnaire-results.get",
  method: "GET",
  path: "/api/v1/teacher/questionnaires/{id}/results",
  inventory: "app/api/teacher/questionnaires/[id]/results/route.ts",
  access: "course_teacher",
  summary:
    "Whether the results of a questionnaire are published, for a teacher of its course: {id, publishedOn}, the day of the publication or null. A student, a teacher of another course, another institution, an unknown and a malformed id all read the same 404.",
  request: { params: IdParams },
  responses: [
    {
      status: 200,
      description: "the day of the publication, or null",
      body: closed({ id: Uuid, publishedOn: Type.Union([Day, Type.Null()]) }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const studentQuestionnaireResultsListGet = defineRoute({
  id: "student.questionnaire-results.list.get",
  method: "GET",
  path: "/api/v1/student/questionnaire-results",
  inventory: "app/api/student/questionnaire-results/route.ts",
  access: "student_enrolled",
  summary:
    "The questionnaires with published results the student may read, newest first: {questionnaires: [{id, courseId, title, publishedOn}]}. Only of courses the student is enrolled in, and only when the questionnaire was meant for the student: answered by them, or open while they were in the course.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the published results",
      body: closed({ questionnaires: Type.Array(ListItem) }),
      headers: ["cache-control"],
    },
  ],
  errors: [error(401, "unauthorized"), error(403, "forbidden"), error(503, "unavailable")],
});

export const studentQuestionnaireResultsGet = defineRoute({
  id: "student.questionnaire-results.get",
  method: "GET",
  path: "/api/v1/student/questionnaires/{id}/results",
  inventory: "app/api/student/questionnaires/[id]/results/route.ts",
  access: "student_enrolled",
  summary:
    "The published results of a questionnaire that was meant for the student, only as totals: how many sheets came in and, per question in the author's order, the number of answers with the count of every option (single, multiple), the count of every step and the mean (scale) or the mean (number). A question with fewer than 5 answers has null in place of every number. A text question has only the number of answers, never a text. No sheet and no person is in it. Results that are not published, a questionnaire that closed before the student came to the course, another course's, an unknown and a malformed id return the same 404.",
  request: { params: IdParams },
  responses: [
    { status: 200, description: "the totals", body: Results, headers: ["cache-control"] },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const questionnaireResultsRoutes = [
  teacherQuestionnaireResultsPost,
  teacherQuestionnaireResultsGet,
  studentQuestionnaireResultsListGet,
  studentQuestionnaireResultsGet,
] as const;
