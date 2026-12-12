import type { Pool } from "pg";

import type { OpenSession, OpenSessionInput } from "./open-session.ts";

/**
 * The study status a login sends (SRV-MENTOR-PRAVO), the shape of StudyStatus
 * in server/external/srce-auth/study-status.ts, which this area does not
 * import (docs/server-map.md §2). The database checks the values again.
 */
export type LoginStudyStatus = {
  readonly level: "undergraduate" | "graduate" | "integrated";
  readonly yearOfStudy: number;
  readonly programYears: number;
};

/**
 * Records what the AAI attribute gave for the session the login callback has
 * just opened, named by the hash of its token. Without a status the aai row
 * is removed (an ISVU row stays). Resolves true when a row was written.
 */
export type RecordLoginStudyStatus = (input: {
  tokenHash: Buffer;
  studyStatus?: LoginStudyStatus;
}) => Promise<boolean>;

// As OPEN_SESSION_SQL: the role check runs in the same statement, so only a
// plain ductus_auth login, never the web process, reaches the function.
const RECORD_SQL = `
SELECT CASE WHEN (SELECT NOT r.rolsuper AND NOT r.rolbypassrls
                         AND pg_catalog.pg_has_role(r.oid, 'ductus_auth', 'USAGE')
                         AND NOT pg_catalog.pg_has_role(r.oid, 'ductus_app', 'MEMBER')
                    FROM pg_catalog.pg_roles r
                   WHERE r.rolname = session_user AND session_user = current_user)
            THEN identity.record_login_study_status($1, $2, $3, $4)
       END AS recorded`;

export function createRecordLoginStudyStatus(pool: Pick<Pool, "query">): RecordLoginStudyStatus {
  return async ({ tokenHash, studyStatus }) => {
    const { rows } = await pool.query<{ recorded: boolean | null }>(RECORD_SQL, [
      tokenHash,
      studyStatus?.level ?? null,
      studyStatus?.yearOfStudy ?? null,
      studyStatus?.programYears ?? null,
    ]);
    const recorded = rows[0]?.recorded;
    if (typeof recorded !== "boolean") {
      throw new Error("recordLoginStudyStatus: the database connection is not a ductus_auth login");
    }
    return recorded;
  };
}

/**
 * The login's openSession, followed by the study status of the same login
 * once the session is open. The status costs at most the request for a
 * mentor, never the login: a failure to record it is reported to `onError`
 * and the session stands, keeping the status of the previous login.
 */
export function withStudyStatus(
  open: OpenSession,
  record: RecordLoginStudyStatus,
  onError: (error: unknown) => void,
): (input: OpenSessionInput & { studyStatus?: LoginStudyStatus }) => ReturnType<OpenSession> {
  return async (input) => {
    const opened = await open(input);
    if (opened.ok) {
      try {
        await record({
          tokenHash: input.tokenHash,
          ...(input.studyStatus === undefined ? {} : { studyStatus: input.studyStatus }),
        });
      } catch (error) {
        onError(error);
      }
    }
    return opened;
  };
}
