import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { ExamTermDay } from "./faculty-exam-terms.ts";
import { MUTATION_GUARD } from "./shared.ts";

// SRV-PIL-UVODJENJE-PO-KOLEGIJIMA (Ductus#2074; owner, 18. 12.): the move to
// submission through Ductura goes course by course. A confirmed administrator
// of the institution sets for each course the day from which submission goes
// through Ductura (and optionally the last day and the faculty's exam term the
// date is for), and lists every course with its state: none (no date: the
// course works as before), planned (the day is ahead), active, finished. The
// date forces nothing: before it a course works as it did. The institution and
// the author come only from the session, the day is the day in Zagreb.

/** The most courses one list holds. */
export const COURSE_ROLLOUTS_MAX = 1000;

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});

/** none: no date set; planned: the day is ahead; active: from the day; finished: the last day has passed. */
export const CourseRolloutState = Type.Union([
  Type.Literal("none"),
  Type.Literal("planned"),
  Type.Literal("active"),
  Type.Literal("finished"),
]);

/** One course with its standing date; startsOn, endsOn and examTermId are null while none is set. */
export const CourseRollout = closed({
  courseId: Uuid,
  courseName: Type.String({ minLength: 1 }),
  academicYear: Type.String({ pattern: "^[0-9]{4}/[0-9]{4}$" }),
  startsOn: Type.Union([ExamTermDay, Type.Null()]),
  endsOn: Type.Union([ExamTermDay, Type.Null()]),
  examTermId: Type.Union([Uuid, Type.Null()]),
  state: CourseRolloutState,
});

const NOT_ADMIN =
  "A teacher, a student and an account without a confirmed administrator role are 403.";

export const courseRolloutsGet = defineRoute({
  id: "institution.course-rollouts.get",
  method: "GET",
  path: "/api/v1/institution/course-rollouts",
  inventory: "app/api/institution/course-rollouts/route.ts",
  access: "institution_admin",
  summary: `Every course of the caller's institution with the day from which its submission goes through Ductura and its state (none, planned, active, finished; the day in Zagreb), for an administrator of it, by name, academic year, then id; at most 1000 courses. A course with no date is state none and works as before. No query: any query parameter is 422. ${NOT_ADMIN}`,
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [
    {
      status: 200,
      description: "the courses with their dates",
      body: closed({ courses: Type.Array(CourseRollout, { maxItems: COURSE_ROLLOUTS_MAX }) }),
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

export const courseRolloutPut = defineRoute({
  id: "institution.course-rollout.put",
  method: "PUT",
  path: "/api/v1/institution/course-rollouts/{courseId}",
  inventory: "app/api/institution/course-rollouts/[courseId]/route.ts",
  access: "institution_admin",
  summary: `An administrator of the institution sets the date of a course of it: exactly {startsOn, endsOn, examTermId}, at most 1 KiB, sent as application/json. startsOn is a day that exists from 2000-01-01 to 2099-12-31, the day from which submission goes through Ductura; endsOn is the last day (not before startsOn) or null while open; examTermId is a standing exam term of the institution the date is for, or null. Anything else is 422 invalid_input. The same date again writes nothing; a different one replaces it and the earlier one stays in the trail. An unknown course, another institution's, a malformed id and an exam term that is not a standing one of the institution are the same 404. ${NOT_ADMIN} The institution, the author and the time come from the session and the database clock. Nothing is forced: before startsOn the course works as it did.`,
  request: {
    params: closed({ courseId: Type.String({ minLength: 1 }) }),
    contentType: "application/json",
    maxBodyBytes: 1024,
    body: closed({
      startsOn: ExamTermDay,
      endsOn: Type.Union([ExamTermDay, Type.Null()]),
      examTermId: Type.Union([Uuid, Type.Null()]),
    }),
  },
  responses: [{ status: 204, description: "the date is set, or was already" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(400, "invalid_json"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});

export const courseRolloutDelete = defineRoute({
  id: "institution.course-rollout.delete",
  method: "DELETE",
  path: "/api/v1/institution/course-rollouts/{courseId}",
  inventory: "app/api/institution/course-rollouts/[courseId]/route.ts",
  access: "institution_admin",
  summary: `An administrator of the institution clears the date of a course of it; no body. The course is state none again and works as before; the cleared date stays in the trail with who cleared it and when. A course with no date, an unknown course, another institution's and a malformed id are the same 404. ${NOT_ADMIN}`,
  request: { params: closed({ courseId: Type.String({ minLength: 1 }) }) },
  responses: [{ status: 204, description: "the date is cleared" }],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(503, "unavailable"),
  ],
});

export const courseRolloutsRoutes = [
  courseRolloutsGet,
  courseRolloutPut,
  courseRolloutDelete,
] as const;
