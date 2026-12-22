// The problem report port (DAN-851-2c1; contract Ductus#1836 c.6944497890).
// Port of the RPC call in Ductus src/server/support/problem-report-route.ts at
// 81833ca: one withActor transaction per report, one statement, the reference
// checked before it leaves this folder. Who reports, and for which
// institution, comes from the session token inside
// identity.submit_problem_report(), never from a parameter. As in
// interface-locale.ts, every outcome is a Result with an AppError
// (docs/CODE_STYLE.md §8; text in locales/hr.json under `problemReport`) and
// nothing is logged here. Deviations from Ductus, all a 503 there as at the
// route: another SQLSTATE becomes the closed DATABASE_ERROR (the route logs
// that code), reading `code` cannot throw, and rows that are not an array are
// ROW_MALFORMED.
//
// PIL-PRIJAVA-PROBLEMA-SRV (migration 20261222160000): the server's API
// version goes with the report as app.problem_report_api_version, set for
// this transaction alone (a transaction-local setting) before the call, so the
// RPC's signature, and PROBLEM_REPORT_PARAMETERS with it, stay as they were.
// The reporter's role is the database's, from the session; nothing here sends
// it.
import { type AppError, type ProblemReport, type Result } from "../domain/index.ts";

import type { WithActor } from "./with-actor.ts";

const error = (code: string, messageKey: string): AppError => ({ code, messageKey });

/** ZD401: no live session behind the token. */
export const PROBLEM_REPORT_UNAUTHENTICATED = error(
  "PROBLEM_REPORT_UNAUTHENTICATED",
  "problemReport.unauthenticated",
);
/** ZD422: the database refused a value outside its class. */
export const PROBLEM_REPORT_INVALID = error("PROBLEM_REPORT_INVALID", "problemReport.invalid");
/** ZD429: the caller's hourly limit of reports is reached. */
export const PROBLEM_REPORT_TOO_MANY = error("PROBLEM_REPORT_TOO_MANY", "problemReport.too_many");
/** Not exactly one row, or a reference not of the form PR-<10 upper hex>. */
export const PROBLEM_REPORT_ROW_MALFORMED = error(
  "PROBLEM_REPORT_ROW_MALFORMED",
  "problemReport.row_malformed",
);
/** Any other error of the database or of withActor. */
export const PROBLEM_REPORT_DATABASE_ERROR = error(
  "PROBLEM_REPORT_DATABASE_ERROR",
  "problemReport.database_error",
);
export const PROBLEM_REPORT_ERRORS: readonly AppError[] = [
  PROBLEM_REPORT_UNAUTHENTICATED,
  PROBLEM_REPORT_INVALID,
  PROBLEM_REPORT_TOO_MANY,
  PROBLEM_REPORT_ROW_MALFORMED,
  PROBLEM_REPORT_DATABASE_ERROR,
];

/** The report's fields in the order of the RPC's parameters (p_category ... p_sync_state). */
export const PROBLEM_REPORT_PARAMETERS = Object.freeze([
  "category",
  "description",
  "route",
  "appVersion",
  "browserFamily",
  "browserMajor",
  "syncState",
] as const satisfies readonly (keyof ProblemReport)[]);

/**
 * ARH-S9b: one key per press of the button; a repeated request answers with the first reference and
 * writes nothing more. Each of the two routes has its own keys.
 */
export type ProblemReportKey = {
  readonly route: "support.problem-report.post" | "support.problem-reports.post";
  readonly value: string;
};

/** The port the problem report service submits through. */
export type ProblemReportStore = {
  /**
   * SRV-ADMIN-1 (OA-7): with `courseId`, a course report about that course of
   * the reporter (identity.submit_course_problem_report); a course outside the
   * reporter's reach is PROBLEM_REPORT_INVALID, like any value outside its class.
   */
  submit(
    token: string,
    report: ProblemReport,
    courseId?: string,
    key?: ProblemReportKey,
  ): Promise<Result<string>>;
};

// Spelled out in full, as in Ductus, so a search for "identity.<name>(" finds it.
const SUBMIT_SQL =
  "SELECT identity.submit_problem_report($1, $2, $3, $4, $5, $6::integer, $7) AS reference";
const SUBMIT_COURSE_SQL =
  "SELECT identity.submit_course_problem_report($1::uuid, $2, $3, $4, $5, $6::integer, $7) AS reference";
const SUBMIT_SUPPORT_WITH_KEY_SQL =
  "SELECT identity.submit_support_problem_report_with_key($1::uuid, $2, $3, $4, $5, $6, $7::integer, $8) AS reference";
const SUBMIT_WITH_KEY_SQL =
  "SELECT identity.submit_problem_report_with_key($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8::integer, $9) AS reference";
const API_VERSION_SQL =
  "SELECT pg_catalog.set_config('app.problem_report_api_version', $1, true) AS api_version";
/** A bare release (the CHECK of identity.problem_report.api_version). */
const API_VERSION = /^(?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3})\.(?:0|[1-9][0-9]{0,3})$/;
const REFERENCE = /^PR-[0-9A-F]{10}$/;
const KNOWN: ReadonlyMap<unknown, AppError> = new Map([
  ["ZD401", PROBLEM_REPORT_UNAUTHENTICATED],
  ["ZD422", PROBLEM_REPORT_INVALID],
  // Only the request key: with other content, or of a report deleted since. The routes declare
  // neither 409 nor 404, and sending the same request again would not help.
  ["ZD409", PROBLEM_REPORT_INVALID],
  ["ZD404", PROBLEM_REPORT_INVALID],
  ["ZD429", PROBLEM_REPORT_TOO_MANY],
]);
const fail = (e: AppError): { ok: false; error: AppError } => ({ ok: false, error: e });

/** The code of a database error; a getter or Proxy that throws has none. */
function codeOf(thrown: unknown): unknown {
  try {
    return thrown && typeof thrown === "object" && "code" in thrown ? thrown.code : undefined;
  } catch {
    return undefined;
  }
}

/** The one row's reference, or null; reading what withActor answered may throw. */
function referenceOf(result: unknown): string | null {
  const rows: unknown = (result as { rows?: unknown }).rows;
  if (!Array.isArray(rows) || rows.length !== 1) return null;
  const row: unknown = rows[0];
  if (row === null || typeof row !== "object") return null;
  const reference: unknown = (row as { reference?: unknown }).reference;
  return typeof reference === "string" && REFERENCE.test(reference) ? reference : null;
}

/** The call for a report: with a key, the one of the route the key belongs to. */
function callOf(
  values: readonly unknown[],
  courseId: string | undefined,
  key: ProblemReportKey | undefined,
): [string, unknown[]] {
  if (key?.route === "support.problem-report.post") {
    return [SUBMIT_SUPPORT_WITH_KEY_SQL, [key.value, ...values]];
  }
  if (key !== undefined) return [SUBMIT_WITH_KEY_SQL, [key.value, courseId ?? null, ...values]];
  // The course call takes the course in place of the category, which is "course".
  return courseId === undefined
    ? [SUBMIT_SQL, [...values]]
    : [SUBMIT_COURSE_SQL, [courseId, ...values.slice(1)]];
}

/**
 * The problem report port over a withActor; it never throws. `apiVersion` is
 * the server's API version (contracts API_VERSION), stored with each report;
 * one that is not a bare release is a programming error and throws here, at
 * composition, never per report.
 */
export function createProblemReportStore(
  withActor: WithActor,
  apiVersion: string,
): ProblemReportStore {
  if (!API_VERSION.test(apiVersion)) throw new TypeError("apiVersion must be a bare release");
  return {
    async submit(token, report, courseId, key) {
      let result: unknown;
      try {
        const values = PROBLEM_REPORT_PARAMETERS.map((key) => report[key]);
        const [sql, parameters] = callOf(values, courseId, key);
        result = await withActor(token, async (tx) => {
          await tx.query(API_VERSION_SQL, [apiVersion]);
          return tx.query<{ reference: unknown }>(sql, parameters);
        });
      } catch (thrown) {
        return fail(KNOWN.get(codeOf(thrown)) ?? PROBLEM_REPORT_DATABASE_ERROR);
      }
      let reference: string | null;
      try {
        // A getter or Proxy in the answer must not escape as a rejected promise.
        reference = referenceOf(result);
      } catch {
        reference = null;
      }
      if (reference === null) return fail(PROBLEM_REPORT_ROW_MALFORMED);
      return { ok: true, value: reference };
    },
  };
}
