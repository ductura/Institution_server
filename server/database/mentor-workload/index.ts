import { parseMentorWorkload, type MentorWorkload } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";

// SRV-MENTOR-OPTEREC: one call of the definer RPC
// (db/main/migrations/20261222210000_mentor_workload.sql), as one JSON value so
// an institution without mentors still carries its instant. WITH ORDINALITY
// keeps the function's order (by name, never by the counts) through json_agg.
// The database decides who reads (ZD401, ZD403); the domain checks the shape.
const SQL = `SELECT json_build_object(
  'asOf', pg_catalog.statement_timestamp(),
  'mentors', (SELECT json_agg(json_build_object(
                'asOf', w.as_of, 'mentorId', w.mentor_id, 'givenName', w.given_name,
                'familyName', w.family_name, 'mentees', w.mentees, 'awaitingReview', w.awaiting_review)
                ORDER BY w.ord)
                FROM app.institution_mentor_workload() WITH ORDINALITY
                  AS w (as_of, mentor_id, given_name, family_name, mentees, awaiting_review, ord))
) AS "workload"`;

export type MentorWorkloadResult =
  | { readonly status: "unauthenticated" }
  | { readonly status: "forbidden" }
  | { readonly status: "ok"; readonly workload: MentorWorkload };

const codeOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;

/** The administrator's read of the mentor workload; throws on an answer that is not whole. */
export function createMentorWorkloadReader(withActor: WithActor) {
  return async (token: string): Promise<MentorWorkloadResult> => {
    let rows: readonly Record<string, unknown>[];
    try {
      ({ rows } = await withActor(token, (tx) => tx.query<Record<string, unknown>>(SQL)));
    } catch (error) {
      if (codeOf(error) === "ZD401") return { status: "unauthenticated" };
      if (codeOf(error) === "ZD403") return { status: "forbidden" };
      throw error;
    }
    if (rows.length !== 1) throw new Error("mentor workload: expected one row");
    const workload = parseMentorWorkload(rows[0]!.workload);
    if (workload === null) throw new Error("mentor workload: invalid answer");
    return { status: "ok", workload };
  };
}
