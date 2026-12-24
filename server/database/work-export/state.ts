// LEKTA-IZVOZ-VERZIJE (DAN-1677, attack plan Ductus#2089, addition 2): whether the rules an export
// of one version follows are known. app.work_export_rules_state decides access exactly as
// app.read_work_export does and answers one not_found for every refusal (C-23); it gives no text
// and writes nothing. An answer outside the closed set throws and is the route's 503: a failed
// read never looks like known rules or like a missing record.
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

export type WorkExportRulesState = "in_force" | "found" | "not_recorded";

/** The answer for `documentId` and the session `token`; a null revision asks for the newest. */
export type WorkExportRulesStateReader = (
  token: string,
  documentId: string,
  revision: number | null,
) => Promise<WorkExportRulesState | "not_found" | "unauthenticated">;

const SQL = "SELECT app.work_export_rules_state($1, $2::bigint) AS state";
const STATES = ["in_force", "found", "not_recorded", "not_found"] as const;

export function createWorkExportRulesStateReader(withActor: WithActor): WorkExportRulesStateReader {
  return async (token, documentId, revision) => {
    try {
      return await withWork(withActor, token, documentId, async (tx, { id }) => {
        const { rows } = await tx.query<{ state: unknown }>(SQL, [id, revision]);
        const state = STATES.find((known) => known === rows[0]?.state);
        if (rows.length !== 1 || state === undefined) throw new Error("work export rules: state");
        return state;
      });
    } catch (error) {
      // ZD401: no open session (DAN-85). Anything else is the route's 503.
      if (error instanceof Error && "code" in error && error.code === "ZD401")
        return "unauthenticated";
      throw error;
    }
  };
}
