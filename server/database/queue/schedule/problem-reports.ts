// PIL-PRIJAVA-PROBLEMA-SRV (owner decision 11. 12. 2026.): the retention
// role's call of identity.purge_problem_reports (migration 20261222150000),
// the port of the scheduled job in server/support. As createEndedSessionsPurge:
// `purge` removes the reports sent before the cut, with their state trail, and
// returns how many reports went; `count` runs the same call in a transaction
// it always rolls back. ZD422 (a cut inside the 180 days, or none) is
// `invalid_cut`, a row of another shape `invalid_count`, anything else
// `purge_unavailable`; never database text.
import { createCutPurge, type EndedSessionsPurge, type RetentionClient } from "./ended-sessions.ts";

/** Same shape as the sessions' purge: purge(before) and count(before). */
export type ProblemReportsPurge = EndedSessionsPurge;

const PURGE_SQL = "SELECT identity.purge_problem_reports($1::timestamptz) AS deleted";

export function createProblemReportsPurge(client: RetentionClient): ProblemReportsPurge {
  return createCutPurge(client, PURGE_SQL);
}
