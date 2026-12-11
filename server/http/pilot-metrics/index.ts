import { Value } from "@sinclair/typebox/value";

import {
  InstitutionUsageMetrics,
  institutionUsageMetricsGet,
  pilotMetricsGet,
  PILOT_METRICS_MIN_GROUP,
  SESSION_ROLES,
  USAGE_STUDENT_STEPS,
  USAGE_TEACHER_STEPS,
  type PilotMetrics,
} from "../../contracts/index.ts";
import {
  createInstitutionUsageReader,
  createPilotMetricsReader,
  type InstitutionUsageResult,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

/**
 * GET /api/v1/ops/pilot-metrics (SRV-1906, plan P-D6). An operator path:
 * step 8 of the pipeline lets only a listed operator with a confirmed second
 * factor reach this handler. The handler adds the same-origin read, no query
 * and the numbers of the database, which already hides small groups.
 */
export function createPilotMetricsRouteFor({ withActor }: { withActor: WithActor }): Route {
  const read = createPilotMetricsReader(withActor);
  return {
    contract: pilotMetricsGet,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthenticated");
      const target = request.url ?? "";
      const queryAt = target.indexOf("?");
      if (queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0) {
        return sendProblem(response, 422, "invalid_input");
      }
      try {
        const result = await read(token);
        if (result.status === "unauthenticated") {
          return sendProblem(response, 401, "unauthenticated");
        }
        const m = result.metrics;
        const body: PilotMetrics = {
          asOf: m.asOf.toISOString(),
          minimumGroup: PILOT_METRICS_MIN_GROUP,
          submissions: { recorded: m.submissionsRecorded, notRecorded: m.submissionsNotRecorded },
          receipts: { issued: m.receiptsIssued, pending: m.receiptsPending },
          helpRequests: { total: m.helpRequests, saveProblems: m.saveProblemReports },
          receiptTime: { p50Ms: m.receiptP50Ms, p95Ms: m.receiptP95Ms },
        };
        sendJson(response, 200, body);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), pilotMetricsGet.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}

type UsageRows = Extract<InstitutionUsageResult, { status: "ok" }>;

/**
 * The answer of the database as the contract's body, or undefined when a day,
 * a role or a step is missing, repeated or out of order.
 */
export function usageBodyOf(result: UsageRows): InstitutionUsageMetrics | undefined {
  const days = [...new Set(result.active.map((row) => row.day))].sort();
  const active = days.map((day) => ({
    day,
    byRole: SESSION_ROLES.map((role) => {
      const rows = result.active.filter((row) => row.day === day && row.role === role);
      return { role, users: rows.length === 1 ? rows[0]!.users : Number.NaN };
    }),
  }));
  const flow = (name: "student" | "teacher", steps: readonly string[]) => {
    const rows = result.flows
      .filter((row) => row.flow === name)
      .sort((a, b) => a.stepNo - b.stepNo);
    if (rows.length !== steps.length) return undefined;
    if (rows.some((row, i) => row.step !== steps[i] || row.stepNo !== i + 1)) return undefined;
    if (rows.at(-1)!.stoppedAfter !== null) return undefined;
    return rows.map(({ step, reached, stoppedAfter }) => ({ step, reached, stoppedAfter }));
  };
  const body = {
    asOf: result.asOf.toISOString(),
    minimumGroup: PILOT_METRICS_MIN_GROUP,
    active,
    flows: {
      student: flow("student", USAGE_STUDENT_STEPS),
      teacher: flow("teacher", USAGE_TEACHER_STEPS),
    },
  };
  return Value.Check(InstitutionUsageMetrics, body) ? body : undefined;
}

export type InstitutionUsageReader = (token: string) => Promise<InstitutionUsageResult>;

/**
 * GET /api/v1/institution/usage-metrics (PIL-KORISTENJE-SRV): the usage
 * numbers of the pilot for the confirmed administrator of the caller's
 * institution. The database decides who reads (ZD401, ZD403) and hides small
 * groups; the handler adds the same-origin read, no query and the contract
 * check of the answer (anything outside it is 503).
 */
export function createInstitutionUsageMetricsRoute(read: InstitutionUsageReader): Route {
  return {
    contract: institutionUsageMetricsGet,
    async handle(request, response) {
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const target = request.url ?? "";
      const queryAt = target.indexOf("?");
      if (queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0) {
        return sendProblem(response, 422, "invalid_input");
      }
      try {
        const result = await read(token);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
        const body = usageBodyOf(result);
        if (body !== undefined) return sendJson(response, 200, body);
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          institutionUsageMetricsGet.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), institutionUsageMetricsGet.id);
      }
      sendProblem(response, 503, "unavailable");
    },
  };
}

/** The route over main's application withActor; server/server.ts mounts it. */
export function createInstitutionUsageMetricsRouteFor({
  withActor,
}: {
  withActor: WithActor;
}): Route {
  return createInstitutionUsageMetricsRoute(createInstitutionUsageReader(withActor));
}
