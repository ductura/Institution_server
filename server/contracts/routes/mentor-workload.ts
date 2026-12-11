// SRV-MENTOR-OPTEREC (owner decision 11. 12. 2026., Ductus#2071): the workload
// of the mentors of an institution for its administrator. Per mentor only two
// counts and the mentor's own name pair; never a student, an assignment, a
// work or a text (db/main/migrations/20261222190000_mentor_workload.sql).
import { Type, type Static } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { END, Name } from "./teacher.ts";

/** The most mentors one answer carries; an institution has far fewer teachers. */
export const MENTOR_WORKLOAD_MAX_MENTORS = 10_000;

/** Lowercase UUID, as the database returns it. */
const Uuid = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
const Count = Type.Integer({ minimum: 0, maximum: 2_147_483_647 });

export const MentorWorkloadRow = closed({
  mentorId: Uuid,
  /** The two AAI@EduHr attributes; null when the provider released none. */
  name: Type.Union([closed({ givenName: Name, familyName: Name }), Type.Null()]),
  /** Distinct students of the mentor's open mentorships. */
  mentees: Count,
  /** Live submissions of those mentorships not yet marked reviewed by the mentor. */
  awaitingReview: Count,
});
export type MentorWorkloadRow = Static<typeof MentorWorkloadRow>;

export const InstitutionMentorWorkload = closed({
  /** Date.toISOString of the instant the numbers were counted. */
  asOf: Type.String({ pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z${END}` }),
  /** Ordered by family name, given name and id (no name last), never by the counts. */
  mentors: Type.Array(MentorWorkloadRow, { maxItems: MENTOR_WORKLOAD_MAX_MENTORS }),
});
export type InstitutionMentorWorkload = Static<typeof InstitutionMentorWorkload>;

export const institutionMentorWorkloadGet = defineRoute({
  id: "institution.mentor-workload.get",
  method: "GET",
  path: "/api/v1/institution/mentor-workload",
  inventory: "app/api/institution/mentor-workload/route.ts",
  access: "institution_admin",
  summary:
    "The workload of the mentors of the caller's institution, for its confirmed administrator: one row per account with a confirmed, unrevoked teacher role there and per account with an open mentorship there, with the mentor's name pair (null when the provider released none), mentees (the distinct students of the mentor's open mentorships) and awaitingReview (the live submissions of the assignments of those mentorships, by the mentored student, whose submitted revision the mentor has not marked reviewed). Ordered by family name, given name and id, never by the counts. No student, assignment, work or text; no filter. The institution comes from the session. Any other account is 403; without a live session 401.",
  request: { query: Type.Object({}, { maxProperties: 0 }) },
  responses: [{ status: 200, description: "the mentor workload", body: InstitutionMentorWorkload }],
  errors: [
    error(401, "unauthorized"),
    error(403, "forbidden"),
    error(422, "invalid_input"),
    error(503, "unavailable"),
  ],
});
