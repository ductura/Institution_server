// IDN-1-SRV: the institution's confirmation of a student's study status, only through
// app.confirm_study_status and app.institution_study_status (migration
// 20261228160000_study_confirmation.sql). The RPCs decide who may (a confirmed administrator in
// force of the session's institution, never for themself) and raise ZD401, ZD403, ZD404, ZD409 or
// ZD422; this file only checks the shape of their one row. The read also returns whose session it
// was, in the same transaction, for the record of the read (log_read).
import type { WithActor } from "../index.ts";

const CONFIRM_SQL = `SELECT app.confirm_study_status($1, $2, $3, $4) AS changed`;
const STATUS_SQL = `SELECT source, study_level AS "studyLevel", year_of_study AS "yearOfStudy",
       program_years AS "programYears", recorded_at AS "recordedAt",
       confirmed_by AS "confirmedBy", given_name AS "givenName", family_name AS "familyName"
  FROM app.institution_study_status($1)`;
const VIEWER_SQL = `SELECT user_id AS "userId", institution_id AS "institutionId" FROM app.current_actor()`;

export type StudyValues = {
  readonly studyLevel: "undergraduate" | "graduate" | "integrated";
  readonly yearOfStudy: number;
  readonly programYears: number;
};

export type InstitutionStudyStatus = {
  readonly source: string;
  readonly studyLevel: string;
  readonly yearOfStudy: number;
  readonly programYears: number;
  readonly recordedAt: string;
  readonly confirmedBy: {
    readonly personId: string;
    readonly name: { readonly givenName: string; readonly familyName: string } | null;
  } | null;
};

const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** The status of the one row, null for a student without one; throws on a row it cannot vouch for. */
export function studyStatusOf(row: Record<string, unknown>): InstitutionStudyStatus | null {
  if (row.source === null) {
    if (Object.values(row).some((value) => value !== null)) {
      throw new Error("invalid study status row");
    }
    return null;
  }
  const { source, studyLevel, yearOfStudy, programYears, confirmedBy, givenName, familyName } = row;
  const recordedAt = new Date(row.recordedAt as string | Date);
  if (
    !text(source) ||
    !text(studyLevel) ||
    typeof yearOfStudy !== "number" ||
    typeof programYears !== "number" ||
    Number.isNaN(recordedAt.getTime()) ||
    // A confirmation says who gave it, and only a confirmation does.
    (source === "institution") !== text(confirmedBy) ||
    text(givenName) !== text(familyName)
  ) {
    throw new Error("invalid study status row");
  }
  return {
    source,
    studyLevel,
    yearOfStudy,
    programYears,
    recordedAt: recordedAt.toISOString(),
    confirmedBy: text(confirmedBy)
      ? {
          personId: confirmedBy,
          name: text(givenName) && text(familyName) ? { givenName, familyName } : null,
        }
      : null,
  };
}

export function createStudyConfirmationStore(withActor: WithActor) {
  return {
    confirm: (token: string, userId: string, values: StudyValues) =>
      withActor(token, async (tx): Promise<boolean> => {
        const { rows } = await tx.query<Record<string, unknown>>(CONFIRM_SQL, [
          userId,
          values.studyLevel,
          values.yearOfStudy,
          values.programYears,
        ]);
        const changed = rows[0]?.changed;
        if (rows.length !== 1 || typeof changed !== "boolean") {
          throw new Error("invalid study confirmation result");
        }
        return changed;
      }),

    read: (token: string, userId: string) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<Record<string, unknown>>(STATUS_SQL, [userId]);
        const actor = await tx.query<Record<string, unknown>>(VIEWER_SQL, []);
        const viewer = actor.rows[0];
        if (rows.length !== 1 || !text(viewer?.userId) || !text(viewer.institutionId)) {
          throw new Error("invalid study status result");
        }
        return {
          status: studyStatusOf(rows[0]!),
          viewer: { userId: viewer.userId, institutionId: viewer.institutionId },
        };
      }),
  };
}

export type StudyConfirmationStore = ReturnType<typeof createStudyConfirmationStore>;
