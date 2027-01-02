// FAK-16-SRV: a student's studies at the faculties (units) of one institution, and the request for a
// mentor at one of them, only through the RPCs of migration 20270102280000_unit_studies.sql. The RPCs
// decide who may and raise ZD401, ZD403, ZD404, ZD409 or ZD422; this file only checks the shape of
// what they return. The administrator's read also returns whose session it was, in the same
// transaction, for the record of the read (log_read).
import type { ActorTransaction, StudyValues, WithActor } from "../index.ts";

const SET_SQL = `SELECT app.set_student_unit_study($1, $2, $3, $4, $5) AS value`;
const LIST_SQL = `SELECT unit_id AS "unitId", unit_name AS "unitName", study_level AS "studyLevel",
       year_of_study AS "yearOfStudy", program_years AS "programYears", recorded_at AS "recordedAt"
  FROM app.institution_unit_studies($1)`;
const OWN_SQL = `SELECT unit_id AS "unitId", unit_name AS "unitName", study_level AS "studyLevel",
       year_of_study AS "yearOfStudy", program_years AS "programYears",
       eligible AS "mentorshipEligible", request_id AS "openRequestId", mentorship_id AS "mentorshipId"
  FROM app.my_unit_studies()`;
const REQUEST_SQL = `SELECT app.request_unit_mentorship($1, $2, $3) AS value`;
const UNITS_SQL = `SELECT request_id AS "requestId", unit_id AS "unitId", unit_name AS "unitName"
  FROM app.teacher_request_units()`;
const VIEWER_SQL = `SELECT user_id AS "userId", institution_id AS "institutionId" FROM app.current_actor()`;

type Row = Record<string, unknown>;
type Viewer = { readonly userId: string; readonly institutionId: string };

async function viewerOf(tx: ActorTransaction): Promise<Viewer> {
  const { rows } = await tx.query<{ readonly [K in keyof Viewer]: string | null }>(VIEWER_SQL, []);
  // Without a session the function still returns a row, of nulls.
  const { userId = null, institutionId = null } = rows[0] ?? {};
  if (userId === null || institutionId === null) {
    throw Object.assign(new Error("no session"), { code: "ZD401" });
  }
  return { userId, institutionId };
}

/** The one value of a function that returns one; throws on anything but `type`. */
async function valueOf(
  tx: ActorTransaction,
  sql: string,
  values: readonly unknown[],
  type: string,
) {
  const { rows } = await tx.query<Row>(sql, values);
  const value = rows[0]?.value;
  if (rows.length !== 1 || typeof value !== type) throw new Error("invalid unit study result");
  return value;
}

export function createUnitStudyStore(withActor: WithActor) {
  return {
    /** Records the study at the unit, or ends it with null; false when it already stood so. */
    set: (token: string, userId: string, unitId: string, study: StudyValues | null) =>
      withActor(token, async (tx) => {
        const values = [study?.studyLevel, study?.yearOfStudy, study?.programYears];
        const changed = await valueOf(
          tx,
          SET_SQL,
          [userId, unitId, ...values.map((value) => value ?? null)],
          "boolean",
        );
        return changed as boolean;
      }),

    list: (token: string, userId: string) =>
      withActor(token, async (tx) => {
        const { rows } = await tx.query<Row & { recordedAt: string | Date }>(LIST_SQL, [userId]);
        return {
          studies: rows.map((row) => ({
            ...row,
            recordedAt: new Date(row.recordedAt).toISOString(),
          })),
          viewer: await viewerOf(tx),
        };
      }),

    own: (token: string) => withActor(token, async (tx) => (await tx.query<Row>(OWN_SQL, [])).rows),

    request: (token: string, unitId: string, teacherId: string, workType: string) =>
      withActor(
        token,
        async (tx) =>
          (await valueOf(tx, REQUEST_SQL, [unitId, teacherId, workType], "string")) as string,
      ),

    /** The unit of each open request to the caller; empty for anyone but a teacher. */
    requestUnits: (token: string) =>
      withActor(token, async (tx) => {
        await viewerOf(tx);
        return (await tx.query<Row>(UNITS_SQL, [])).rows;
      }),
  };
}

export type UnitStudyStore = ReturnType<typeof createUnitStudyStore>;
