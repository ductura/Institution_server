import type { WithActor } from "../index.ts";

// One call of the definer RPC (db/main/migrations/20261202190500_pilot_metrics.sql).
// The database already hides small groups and rounds down to a multiple of
// five; the reader checks it again and refuses any other count.
const SQL = `SELECT as_of AS "asOf",
       submissions_recorded AS "submissionsRecorded",
       submissions_not_recorded AS "submissionsNotRecorded",
       receipts_issued AS "receiptsIssued",
       receipts_pending AS "receiptsPending",
       help_requests AS "helpRequests",
       save_problem_reports AS "saveProblemReports",
       receipt_p50_ms AS "receiptP50Ms",
       receipt_p95_ms AS "receiptP95Ms"
  FROM app.pilot_metrics()`;

const MIN_GROUP = 5;

export type PilotMetricsRow = {
  readonly asOf: Date;
  readonly submissionsRecorded: number | null;
  readonly submissionsNotRecorded: number | null;
  readonly receiptsIssued: number | null;
  readonly receiptsPending: number | null;
  readonly helpRequests: number | null;
  readonly saveProblemReports: number | null;
  readonly receiptP50Ms: number | null;
  readonly receiptP95Ms: number | null;
};

export type PilotMetricsResult =
  | { readonly status: "unauthenticated" }
  | { readonly status: "ok"; readonly metrics: PilotMetricsRow };

type Row = Record<string, unknown>;

const isCount = (value: unknown): value is number | null =>
  value === null ||
  (typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value % MIN_GROUP === 0);
const isDuration = (value: unknown): value is number | null =>
  value === null || (typeof value === "number" && Number.isSafeInteger(value) && value >= 0);

const isNotAuthenticated = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ZD401";

export function createPilotMetricsReader(withActor: WithActor) {
  return async (token: string): Promise<PilotMetricsResult> => {
    let rows: readonly Row[];
    try {
      ({ rows } = await withActor(token, (tx) => tx.query<Row>(SQL)));
    } catch (error) {
      if (isNotAuthenticated(error)) return { status: "unauthenticated" };
      throw error;
    }
    if (rows.length !== 1) throw new Error("pilot metrics: expected one row");
    const row = rows[0]!;
    const count = (name: string): number | null => {
      const value = row[name];
      if (!isCount(value)) throw new Error("pilot metrics: invalid row");
      return value;
    };
    const duration = (name: string): number | null => {
      const value = row[name];
      if (!isDuration(value)) throw new Error("pilot metrics: invalid row");
      return value;
    };
    const asOf = row.asOf;
    if (!(asOf instanceof Date) || Number.isNaN(asOf.getTime())) {
      throw new Error("pilot metrics: invalid row");
    }
    return {
      status: "ok",
      metrics: {
        asOf,
        submissionsRecorded: count("submissionsRecorded"),
        submissionsNotRecorded: count("submissionsNotRecorded"),
        receiptsIssued: count("receiptsIssued"),
        receiptsPending: count("receiptsPending"),
        helpRequests: count("helpRequests"),
        saveProblemReports: count("saveProblemReports"),
        receiptP50Ms: duration("receiptP50Ms"),
        receiptP95Ms: duration("receiptP95Ms"),
      },
    };
  };
}

// PIL-KORISTENJE-SRV: the administrator's usage numbers
// (db/main/migrations/20261222150000_usage_metrics.sql). Both reads in one
// statement, so they share one cutoff. The database decides who reads (ZD401,
// ZD403) and already hides small groups; the reader checks the shape again.
const USAGE_SQL = `SELECT
  (SELECT json_agg(json_build_object('asOf', a.as_of, 'day', to_char(a.day, 'YYYY-MM-DD'),
                                     'role', a.role, 'users', a.users) ORDER BY a.day, a.role)
     FROM app.institution_usage_active() a) AS "active",
  (SELECT json_agg(json_build_object('asOf', f.as_of, 'flow', f.flow, 'stepNo', f.step_no, 'step', f.step,
                                     'reached', f.reached, 'stoppedAfter', f.stopped_after)
                   ORDER BY f.flow, f.step_no)
     FROM app.institution_usage_flows() f) AS "flows"`;

/** The days and roles of the active accounts, the steps of the two flows. */
const USAGE_DAYS = 28;
const USAGE_ROLES = 6;
const USAGE_STEPS = 4;

export type UsageActiveRow = {
  readonly day: string;
  readonly role: string;
  readonly users: number | null;
};
export type UsageFlowRow = {
  readonly flow: "student" | "teacher";
  readonly stepNo: number;
  readonly step: string;
  readonly reached: number | null;
  readonly stoppedAfter: number | null;
};

export type InstitutionUsageResult =
  | { readonly status: "unauthenticated" }
  | { readonly status: "forbidden" }
  | {
      readonly status: "ok";
      readonly asOf: Date;
      readonly active: readonly UsageActiveRow[];
      readonly flows: readonly UsageFlowRow[];
    };

const isForbidden = (error: unknown): boolean =>
  typeof error === "object" && error !== null && (error as { code?: unknown }).code === "ZD403";

const DAY = /^\d{4}-\d{2}-\d{2}$/;

const invalid = (): never => {
  throw new Error("institution usage: invalid row");
};

const instantOf = (value: unknown): Date => {
  if (typeof value !== "string") return invalid();
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? invalid() : at;
};

export function createInstitutionUsageReader(withActor: WithActor) {
  return async (token: string): Promise<InstitutionUsageResult> => {
    let rows: readonly Row[];
    try {
      ({ rows } = await withActor(token, (tx) => tx.query<Row>(USAGE_SQL)));
    } catch (error) {
      if (isNotAuthenticated(error)) return { status: "unauthenticated" };
      if (isForbidden(error)) return { status: "forbidden" };
      throw error;
    }
    if (rows.length !== 1) throw new Error("institution usage: expected one row");
    const { active: activeRaw, flows: flowsRaw } = rows[0]!;
    if (!Array.isArray(activeRaw) || activeRaw.length !== USAGE_DAYS * USAGE_ROLES)
      return invalid();
    if (!Array.isArray(flowsRaw) || flowsRaw.length !== 2 * USAGE_STEPS) return invalid();
    const asOfs = new Set<number>();
    const active = activeRaw.map((raw: Row): UsageActiveRow => {
      asOfs.add(instantOf(raw.asOf).getTime());
      const { day, role, users } = raw;
      if (typeof day !== "string" || !DAY.test(day) || typeof role !== "string") return invalid();
      if (!isCount(users)) return invalid();
      return { day, role, users };
    });
    const flows = flowsRaw.map((raw: Row): UsageFlowRow => {
      asOfs.add(instantOf(raw.asOf).getTime());
      const { flow, stepNo, step, reached, stoppedAfter } = raw;
      if (flow !== "student" && flow !== "teacher") return invalid();
      if (typeof stepNo !== "number" || !Number.isInteger(stepNo) || typeof step !== "string") {
        return invalid();
      }
      if (!isCount(reached) || !isCount(stoppedAfter)) return invalid();
      return { flow, stepNo, step, reached, stoppedAfter };
    });
    if (asOfs.size !== 1) return invalid();
    return { status: "ok", asOf: new Date([...asOfs][0]!), active, flows };
  };
}
