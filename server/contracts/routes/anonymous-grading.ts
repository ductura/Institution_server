import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { MUTATION_GUARD } from "./shared.ts";

// ANON-OCJENJIVANJE-SRV (Daniel 18 Dec 2026): anonymous grading of one assignment. While it is
// on, the teachers' reads of the assignment's works leave the student's name out (overview,
// fast path, works for download, status export; the course roster leaves the assignment out);
// the course teacher reveals the names once every submitted work has a published grade, and
// the reveal is recorded with who and when. New routes; no existing route changes its schema.
// Database: 20261226150000 (collaboration.anonymous_grading_event and its four functions).

const PATH = "/api/v1/teacher/assignments/{assignmentId}/anonymous-grading";
const INVENTORY = "app/api/teacher/assignments/[assignmentId]/anonymous-grading/route.ts";
const Params = closed({ assignmentId: Type.String({ minLength: 1 }) });
const Instant = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$" });

const NOT_FOUND =
  "A teacher of another course, a student, an administrator, a practice or mentorship assignment, another institution's, an unknown and a malformed id are the same 404 (C-23).";

export const AnonymousGradingView = closed({
  /** off: names are shown; hidden: names are left out; revealed: shown again, for good. */
  state: Type.Union([Type.Literal("off"), Type.Literal("hidden"), Type.Literal("revealed")]),
  /** The time of the latest change (on, off or the reveal); null while never changed. */
  changedAt: Type.Union([Instant, Type.Null()]),
  /** The teacher of the latest change; null without a change or a known name. */
  changedByName: Type.Union([Type.String({ minLength: 1, maxLength: 512 }), Type.Null()]),
  /** Submitted works of the assignment that still have no published grade. */
  ungradedCount: Type.Integer({ minimum: 0, maximum: 1_000_000 }),
});

export const AnonymousGradingSecondView = closed({
  ...AnonymousGradingView.properties,
  /** A student has started a work of the assignment, so the caller may have opened one already. */
  worksStarted: Type.Boolean(),
});

export const teacherAnonymousGradingGet = defineRoute({
  id: "teacher.anonymous-grading.get",
  method: "GET",
  path: PATH,
  inventory: INVENTORY,
  access: "course_teacher",
  summary: `Anonymous grading of an assignment, for its course teacher or a teacher of one of its course's seminar groups: {state, changedAt, changedByName, ungradedCount}. state is off until the course teacher turns it on; while hidden the teachers' reads of the assignment leave the student's name out; revealed is final and names who revealed and when. ungradedCount counts the submitted works without a published grade that the caller reads (a seminar group teacher: those of the group); the reveal, by the course teacher over the whole assignment, waits for zero. No query: any query parameter is 422. ${NOT_FOUND} Read-only.`,
  request: { params: Params, query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the state",
      body: AnonymousGradingView,
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherAnonymousGradingSecondGet = defineRoute({
  id: "teacher.anonymous-grading-second.get",
  method: "GET",
  path: `${PATH}-v2`,
  inventory: "app/api/teacher/assignments/[assignmentId]/anonymous-grading-v2/route.ts",
  access: "course_teacher",
  summary: `Anonymous grading of an assignment with whether work on it has started: the body of teacher.anonymous-grading.get and worksStarted, which counts the works the caller reads (a seminar group teacher: those of the group). Anonymous grading may be turned on after works have started and before the first submission; worksStarted true then asks for a warning, because the teacher may recognise a work already opened. No query: any query parameter is 422. ${NOT_FOUND} Read-only.`,
  request: { params: Params, query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the state",
      body: AnonymousGradingSecondView,
      headers: ["cache-control"],
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherAnonymousGradingPut = defineRoute({
  id: "teacher.anonymous-grading.put",
  method: "PUT",
  path: PATH,
  inventory: INVENTORY,
  access: "course_teacher",
  summary: `The course teacher turns anonymous grading of the assignment on or off: exactly {enabled}, at most 1 KiB, sent as application/json. Only while no work of the assignment is submitted; afterwards, and after a reveal, a change is 409 conflict (turning it off would reveal the names, which only the reveal does). A team assignment and an assignment with a round of peer review are never graded anonymously: turning it on while teams are on or a round is set is 409 conflict; while it is on, turning teams on (institution.assignment-team-setting.put) is 409 conflict and setting a round (peer-review.round.put, which declares no such conflict) is refused as 503 unavailable, recording nothing. changed is false when it already held the value and nothing is recorded. Every change is recorded with the teacher and the time. A malformed body is 422. A seminar group teacher of the course reads but does not change it (404). ${NOT_FOUND} Success follows the database commit.`,
  request: {
    params: Params,
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({ enabled: Type.Boolean() }),
  },
  responses: [
    {
      status: 200,
      description: "the setting is stored",
      body: closed({ changed: Type.Boolean() }),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(404, "not_found"),
    error(409, "conflict"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const teacherAnonymousGradingRevealPost = defineRoute({
  id: "teacher.anonymous-grading.reveal.post",
  method: "POST",
  path: `${PATH}/reveal`,
  inventory: "app/api/teacher/assignments/[assignmentId]/anonymous-grading/reveal/route.ts",
  access: "course_teacher",
  summary: `The course teacher reveals the students' names of an assignment graded anonymously; no body. Only while hidden and only when every submitted work has a published grade: otherwise 409 conflict (ungradedCount of the state says how many are missing). The reveal is final and recorded with the teacher and the time; changed is false when it already happened and nothing more is recorded. A seminar group teacher of the course does not reveal (404). ${NOT_FOUND} Success follows the database commit.`,
  request: { params: Params, maxBodyBytes: 0 },
  responses: [
    {
      status: 200,
      description: "the names are revealed",
      body: closed({ changed: Type.Boolean() }),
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

export const anonymousGradingRoutes = [
  teacherAnonymousGradingGet,
  teacherAnonymousGradingSecondGet,
  teacherAnonymousGradingPut,
  teacherAnonymousGradingRevealPost,
] as const;
