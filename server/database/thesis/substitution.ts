// NF-A-MENTOR-ZAMJENA-SRV (Ductus#2071): a mentor's temporary substitute, only through the RPCs of
// 20261223470000_mentor_substitution.sql. The RPCs decide who may (the mentor proposes, a confirmed
// administrator decides, the mentor or an administrator ends) and raise ZD401, ZD403, ZD404, ZD409
// or ZD422; this file only checks the shape of their answers and maps rows to the contract shapes.
// Nothing here reads a text of a work, a grade, a measure of the writing or a reason for an absence.
import { withStates } from "../notifications/index.ts";
import type { WithActor } from "../index.ts";

export type PersonName = { givenName: string; familyName: string } | null;
export type SubstitutionPart = "mentor" | "substitute" | "student" | "admin";
export type MentorSubstitutionRow = {
  readonly substitutionId: string;
  readonly part: SubstitutionPart;
  readonly mentorshipId: string;
  readonly assignmentId: string | null;
  readonly studentId: string | null;
  readonly workType: string;
  readonly mentorId: string;
  readonly mentorName: PersonName;
  readonly substituteId: string;
  readonly substituteName: PersonName;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly status: string;
  readonly proposedAt: string;
  readonly decidedAt: string | null;
  readonly endedAt: string | null;
};
export type SubstitutionAnswer = { readonly substitutionId: string; readonly status: string };
export type SubstituteNoticeRow = {
  readonly id: string;
  readonly kind: string;
  readonly targetId: string;
  readonly workType: string;
  readonly substituteName: PersonName;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly status: string;
  readonly createdAt: string;
  readonly readAt: string | null;
};

const PROPOSE_SQL = `SELECT substitution_id AS "substitutionId", status
  FROM app.propose_mentor_substitute($1, $2, $3::timestamptz, $4::timestamptz)`;
const DECIDE_SQL = `SELECT substitution_id AS "substitutionId", status
  FROM app.decide_mentor_substitution($1, $2)`;
const END_SQL = `SELECT substitution_id AS "substitutionId", status FROM app.end_mentor_substitution($1)`;
const LIST_SQL = `SELECT id, part, mentorship_id AS "mentorshipId", assignment_id AS "assignmentId",
       student_id AS "studentId", work_type AS "workType", mentor_id AS "mentorId",
       mentor_given_name AS "mentorGivenName", mentor_family_name AS "mentorFamilyName",
       substitute_id AS "substituteId", substitute_given_name AS "substituteGivenName",
       substitute_family_name AS "substituteFamilyName", starts_at AS "startsAt", ends_at AS "endsAt",
       status, proposed_at AS "proposedAt", decided_at AS "decidedAt", ended_at AS "endedAt"
  FROM app.mentor_substitutions()`;
const NOTICES_SQL = `SELECT id, kind, target_id AS "targetId", work_type AS "workType",
       given_name AS "givenName", family_name AS "familyName", starts_at AS "startsAt",
       ends_at AS "endsAt", status, created_at AS "createdAt", read_at AS "readAt"
  FROM institution.list_mentor_substitute_notifications($1) ORDER BY created_at DESC, id DESC`;

const PARTS: ReadonlySet<unknown> = new Set(["mentor", "substitute", "student", "admin"]);

function iso(value: unknown): string {
  if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
    throw new Error("invalid mentor substitution instant");
  }
  return value.toISOString();
}
const isoOrNull = (value: unknown): string | null => (value === null ? null : iso(value));
const nameOf = (given: unknown, family: unknown): PersonName =>
  typeof given === "string" && typeof family === "string"
    ? { givenName: given, familyName: family }
    : null;
const idOrNull = (value: unknown): string | null => {
  if (value === null) return null;
  if (typeof value !== "string") throw new Error("invalid mentor substitution id");
  return value;
};

/** The one row a substitution RPC answers. */
function answerOf(rows: readonly Record<string, unknown>[]): SubstitutionAnswer {
  const row = rows[0];
  if (
    rows.length !== 1 ||
    row === undefined ||
    typeof row.substitutionId !== "string" ||
    typeof row.status !== "string"
  ) {
    throw new Error("invalid mentor substitution answer");
  }
  return { substitutionId: row.substitutionId, status: row.status };
}

export function mapSubstitution(row: Record<string, unknown>): MentorSubstitutionRow {
  if (typeof row.id !== "string" || !PARTS.has(row.part) || typeof row.status !== "string") {
    throw new Error("invalid mentor substitution row");
  }
  return {
    substitutionId: row.id,
    part: row.part as SubstitutionPart,
    mentorshipId: String(row.mentorshipId),
    assignmentId: idOrNull(row.assignmentId),
    studentId: idOrNull(row.studentId),
    workType: String(row.workType),
    mentorId: String(row.mentorId),
    mentorName: nameOf(row.mentorGivenName, row.mentorFamilyName),
    substituteId: String(row.substituteId),
    substituteName: nameOf(row.substituteGivenName, row.substituteFamilyName),
    startsAt: iso(row.startsAt),
    endsAt: iso(row.endsAt),
    status: row.status,
    proposedAt: iso(row.proposedAt),
    decidedAt: isoOrNull(row.decidedAt),
    endedAt: isoOrNull(row.endedAt),
  };
}

export function createMentorSubstitutionStore(withActor: WithActor) {
  return {
    propose: (
      token: string,
      mentorshipId: string,
      input: { substituteId: string; startsAt: string; endsAt: string },
    ) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<Record<string, unknown>>(PROPOSE_SQL, [
          mentorshipId,
          input.substituteId,
          input.startsAt,
          input.endsAt,
        ]);
        return answerOf(rows);
      }),

    decide: (token: string, substitutionId: string, confirm: boolean) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<Record<string, unknown>>(DECIDE_SQL, [
          substitutionId,
          confirm,
        ]);
        return answerOf(rows);
      }),

    end: (token: string, substitutionId: string) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<Record<string, unknown>>(END_SQL, [substitutionId]);
        return answerOf(rows);
      }),

    list: (token: string) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<Record<string, unknown>>(LIST_SQL);
        return rows.map(mapSubstitution);
      }),

    /** Up to 51 rows (one more than a page), each with its archive and snooze. */
    notices: (token: string, before: string | null) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<Record<string, unknown>>(NOTICES_SQL, [before]);
        const mapped: SubstituteNoticeRow[] = rows.map((row) => ({
          id: String(row.id),
          kind: String(row.kind),
          targetId: String(row.targetId),
          workType: String(row.workType),
          substituteName: nameOf(row.givenName, row.familyName),
          startsAt: iso(row.startsAt),
          endsAt: iso(row.endsAt),
          status: String(row.status),
          createdAt: iso(row.createdAt),
          readAt: isoOrNull(row.readAt),
        }));
        return withStates(tx, mapped);
      }),
  };
}

export type MentorSubstitutionStore = ReturnType<typeof createMentorSubstitutionStore>;
