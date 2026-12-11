// PIL-PRIJAVA-PROBLEMA-SRV (owner decision 11. 12. 2026.: retention and
// deletion of problem reports are defined): the scheduled job that removes a
// problem report, with its state trail, 180 days after it was sent. Once a day
// (slot from midnight UTC) it calls identity.purge_problem_reports (migration
// 20261222150000), which only the retention role may execute and which
// refuses a cut inside the 180 days.
//
// The cut is the slot's start minus the 180 days, never the clock at the time
// the job runs: a second run of the same slot removes nothing more. The
// definition says "execute" and its name is on the schedule's EXECUTE_ALLOWED
// list (same decision), so the schedule really deletes; `candidates` is the
// dry run that counts in a transaction it rolls back.
//
// The worker's composition root passes the schedule's registerScheduledJob
// and the retention port (createProblemReportsPurge of the queue's schedule
// folder). The types below are their shapes, written out here: no production
// file outside the queue folder may name it (registry-boundary.test.ts in
// server/database), so this area does not import it, not even as a type.

/** The retention port: identity.purge_problem_reports under the retention role. */
export type ProblemReportsPort = {
  purge(before: Date): Promise<number>;
  count(before: Date): Promise<number>;
};

/** The shape of the schedule's ScheduledJobDefinition. */
export type PurgeProblemReportsJob = {
  readonly name: string;
  readonly mode: "execute" | "dry-run";
  readonly everyMs: number;
  readonly candidates: (slot: Date, signal: AbortSignal) => Promise<number>;
  readonly execute: (slot: Date, signal: AbortSignal) => Promise<number>;
};

export const PURGE_PROBLEM_REPORTS_JOB = "purge_problem_reports";
/** How long a report is kept after it was sent; identity.problem_report_retention() holds the same. */
export const PROBLEM_REPORT_RETENTION_DAYS = 180;
/** One slot a day, from midnight UTC. */
export const PURGE_PROBLEM_REPORTS_EVERY_MS = 86_400_000;

/** The cut for the slot that starts at `slot`: reports sent before it go. */
export function problemReportsCut(slot: Date): Date {
  return new Date(slot.getTime() - PROBLEM_REPORT_RETENTION_DAYS * 86_400_000);
}

export function purgeProblemReportsJob(port: ProblemReportsPort): PurgeProblemReportsJob {
  return Object.freeze({
    name: PURGE_PROBLEM_REPORTS_JOB,
    mode: "execute",
    everyMs: PURGE_PROBLEM_REPORTS_EVERY_MS,
    candidates: (slot: Date) => port.count(problemReportsCut(slot)),
    execute: (slot: Date) => port.purge(problemReportsCut(slot)),
  });
}

/** Registers the job on the worker's schedule. */
export function registerPurgeProblemReports(
  register: (definition: PurgeProblemReportsJob) => void,
  port: ProblemReportsPort,
): void {
  register(purgeProblemReportsJob(port));
}
