// SRV-PREDANO-7 (Ductus#2071 c.7667436658): the database port of the course
// teacher's read of one submitted version of a student's work, the live
// submission or an earlier round. One withActor transaction over existing RPCs
// only (no new right). The work is first named by the reference of the request
// (../work-ref); then:
//   1. app.teacher_work_get           the caller must be a reader of the work; it
//                                     names the assignment and the student, and no
//                                     row is the one not_found of C-23
//   2. app.teacher_submission_history the submissions and withdrawals of that
//                                     student: the revision must be one submitted
//                                     and not withdrawn; its round is the attempt
//   3. app.assignment_submissions     the live submission, to say whether this
//                                     version is the current one
//   4. app.read_work_export           the stored text of that revision; it rechecks
//                                     the teacher's relation, reaches no revision after
//                                     the live submission and writes the teacher's row
//                                     of the access log (replay). Its kind is not used:
//                                     it calls a returned round "saved".
//   5. app.teacher_submission_history again: under READ COMMITTED the submission may
//                                     have been withdrawn while the text was read;
//                                     withdrawals are only ever added, so a revision
//                                     still a version after the read was one during it.
// ZD401 is unauthenticated, ZD403 not_found, anything else unavailable.
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type SubmissionVersionOutcome =
  | {
      readonly status: "ok";
      readonly revision: number;
      readonly round: number;
      readonly current: boolean;
      readonly body: string;
    }
  | { readonly status: "unauthenticated" | "not_found" | "unavailable" };

export type TeacherSubmissionVersion = {
  get(token: string, documentId: string, revision: number): Promise<SubmissionVersionOutcome>;
};

const WORK_SQL =
  'SELECT assignment_id::text AS "assignmentId", student_id::text AS "studentId" FROM app.teacher_work_get($1)';
const HISTORY_SQL = `SELECT kind, attempt, submission_id::text AS "submissionId", revision::text AS revision
  FROM app.teacher_submission_history($1::uuid, $2::uuid)`;
const LIVE_SQL =
  "SELECT submitted, revision::text AS revision FROM app.assignment_submissions($1::uuid) WHERE student_id = $2::uuid";
const TEXT_SQL =
  "SELECT outcome, revision::text AS revision, kind, body FROM app.read_work_export($1, $2::bigint)";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REVISION = /^[1-9][0-9]{0,15}$/;
/** The most rounds a submission has (the contract's bound of round). */
const MAX_ROUND = 1000;

const NOT_FOUND = { status: "not_found" } as const;
const UNAVAILABLE = { status: "unavailable" } as const;

type Row = Record<string, unknown>;
export type SubmissionEvent = {
  kind: "submission" | "withdrawal";
  attempt: number;
  submissionId: string;
  revision: string;
};

function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

/** The history as events, or null for a row of an unexpected shape. */
function eventsOf(rows: readonly Row[]): SubmissionEvent[] | null {
  const events: SubmissionEvent[] = [];
  for (const row of rows) {
    const { kind, attempt, submissionId, revision } = row;
    if (
      (kind !== "submission" && kind !== "withdrawal") ||
      typeof attempt !== "number" ||
      !Number.isInteger(attempt) ||
      attempt < 1 ||
      typeof submissionId !== "string" ||
      !UUID.test(submissionId) ||
      typeof revision !== "string" ||
      !REVISION.test(revision)
    ) {
      return null;
    }
    events.push({ kind, attempt, submissionId, revision });
  }
  return events;
}

/**
 * The round of the asked revision among the submissions not withdrawn (the
 * latest, when the same revision was submitted again), or null when the
 * revision is not a version.
 */
export function roundOf(events: readonly SubmissionEvent[], revision: number): number | null {
  const withdrawn = new Set(
    events.filter((event) => event.kind === "withdrawal").map((event) => event.submissionId),
  );
  let round: number | null = null;
  for (const event of events) {
    if (
      event.kind === "submission" &&
      event.revision === String(revision) &&
      !withdrawn.has(event.submissionId) &&
      (round === null || event.attempt > round)
    ) {
      round = event.attempt;
    }
  }
  return round;
}

export function createTeacherSubmissionVersion(withActor: WithActor): TeacherSubmissionVersion {
  return {
    async get(token, documentId, revision) {
      if (!Number.isSafeInteger(revision) || revision < 1) return NOT_FOUND;
      try {
        return await withWork(
          withActor,
          token,
          documentId,
          async (tx, { id }): Promise<SubmissionVersionOutcome> => {
            const works = (await tx.query<Row>(WORK_SQL, [id])).rows;
            if (works.length === 0) return NOT_FOUND;
            const work = works[0];
            if (
              works.length !== 1 ||
              typeof work?.assignmentId !== "string" ||
              !UUID.test(work.assignmentId) ||
              typeof work.studentId !== "string" ||
              !UUID.test(work.studentId)
            ) {
              return UNAVAILABLE;
            }

            const events = eventsOf(
              (await tx.query<Row>(HISTORY_SQL, [work.assignmentId, work.studentId])).rows,
            );
            if (events === null) return UNAVAILABLE;
            const round = roundOf(events, revision);
            if (round === null) return NOT_FOUND;
            if (round > MAX_ROUND) return UNAVAILABLE;

            const live = (await tx.query<Row>(LIVE_SQL, [work.assignmentId, work.studentId])).rows;
            if (live.length !== 1 || typeof live[0]?.submitted !== "boolean") return UNAVAILABLE;
            const current = live[0].submitted && live[0].revision === String(revision);

            const texts = (await tx.query<Row>(TEXT_SQL, [id, revision])).rows;
            if (texts.length !== 1) return UNAVAILABLE;
            const text = texts[0]!;
            // One answer for every refusal of the RPC (C-23), as for a reader of the
            // work who is not a teacher of it by the replay's relation.
            if (text.outcome === "not_found") return NOT_FOUND;
            if (
              text.outcome !== "found" ||
              text.revision !== String(revision) ||
              (text.kind !== "submitted" && text.kind !== "saved") ||
              typeof text.body !== "string" ||
              text.body === ""
            ) {
              return UNAVAILABLE;
            }
            const after = eventsOf(
              (await tx.query<Row>(HISTORY_SQL, [work.assignmentId, work.studentId])).rows,
            );
            if (after === null) return UNAVAILABLE;
            if (roundOf(after, revision) === null) return NOT_FOUND;
            return { status: "ok", revision, round, current, body: text.body };
          },
        );
      } catch (thrown) {
        const code = codeOf(thrown);
        if (code === "ZD401") return { status: "unauthenticated" };
        if (code === "ZD403") return NOT_FOUND;
        return UNAVAILABLE;
      }
    },
  };
}
