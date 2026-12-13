// NF-O-PRIJAVE-SRV (Ductus#2071): the operator's inbox of problem reports
// across every institution, four routes over one store.
//   GET  /api/v1/ops/problem-reports           the operator's inbox
//   POST /api/v1/ops/problem-reports/updates   the operator sets state and assignment
//       Operator paths: step 3 (network) and step 8 (operator list, second
//       factor) let only an operator reach these handlers, and the database
//       refuses any account without an operator row in force (403).
//   POST /api/v1/problem-reports/escalations   a confirmed administrator passes
//       a report of its institution on to the operator
//   GET  /api/v1/me/problem-reports            the caller's own reports with
//       the institution's and the operator's state
// The HTTP edge only: who reads or changes what is the database's (migration
// 20261223500000). Every escalation and every change of the operator is
// already in the inbox's trail, and every change of the operator in the log
// of the operator's actions, written in the same transaction. The reads refuse
// a cross-site request and any query; the writes go through the shared origin
// layer and the JSON body reader. An answer outside the contract, or a throw,
// is 503 and the throw is reported, never a partial answer.
import { Value } from "@sinclair/typebox/value";

import {
  MY_PROBLEM_REPORTS_PAGE,
  myProblemReportsGet,
  OPERATOR_PROBLEM_REPORTS_PAGE,
  opsProblemReportsGet,
  opsProblemReportUpdatesPost,
  problemReportEscalationsPost,
} from "../../contracts/index.ts";
import {
  createOperatorProblemReportInbox,
  type OperatorProblemReportInbox,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";

import {
  INSTITUTION_BODY_TIMEOUT_MS,
  readInstitutionJson,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

type RouteContract =
  | typeof opsProblemReportsGet
  | typeof opsProblemReportUpdatesPost
  | typeof problemReportEscalationsPost
  | typeof myProblemReportsGet;

type Request = Parameters<Route["handle"]>[0];
type Response = Parameters<Route["handle"]>[1];
type Refusal = { readonly status: string };

export type OperatorProblemReportRouteOptions = {
  readonly store: OperatorProblemReportInbox;
  /** Session activity for an accepted change (session/recordActivity). */
  readonly recordActivity: (token: string) => Promise<unknown>;
  /** For tests: how long a body may take. */
  readonly timeoutMs?: number;
};

const CODES: ReadonlyMap<string, readonly [number, string]> = new Map([
  ["forbidden", [403, "forbidden"]],
  ["not_found", [404, "not_found"]],
  ["invalid", [422, "invalid_input"]],
] as const);

/** A refusal of the store as the route's contract names it; anything else is 503. */
function refusalOf(
  contract: RouteContract,
  status: string,
  unauthenticated: string,
): readonly [number, string] {
  const mapped =
    status === "unauthenticated" ? ([401, unauthenticated] as const) : CODES.get(status);
  if (mapped === undefined) return [503, "unavailable"];
  const named = contract.errors.some(
    (entry) => entry.status === mapped[0] && entry.code === mapped[1],
  );
  return named ? mapped : [503, "unavailable"];
}

/** Only a same-origin read (or none, from a client that sends no header) passes. */
function crossSite(request: Request): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site !== undefined && (site.length !== 1 || site[0] !== "same-origin");
}

function hasQuery(target: string): boolean {
  const queryAt = target.indexOf("?");
  return queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0;
}

/** The answer if it is the contract's, else 503 and the fault reported; true when sent as 200. */
function answer(response: Response, contract: RouteContract, body: unknown): boolean {
  if (Value.Check(contract.responses[0]!.body!, body)) {
    sendJson(response, 200, body);
    return true;
  }
  reportServerError(
    "route",
    new Error("answer outside the contract"),
    requestIdOf(response),
    contract.id,
  );
  sendProblem(response, 503, "unavailable");
  return false;
}

/** A read without a body: same origin, a session, no query, then the store. */
function readRoute<Result extends { status: "ok" }>(
  contract: typeof opsProblemReportsGet | typeof myProblemReportsGet,
  unauthenticated: string,
  read: (token: string) => Promise<Result | Refusal>,
  bodyOf: (result: Result) => unknown,
): Route {
  return {
    contract,
    async handle(request, response) {
      if (crossSite(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, unauthenticated);
      if (hasQuery(request.url ?? "")) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await read(token);
        if (result.status !== "ok") {
          const [status, code] = refusalOf(contract, result.status, unauthenticated);
          return sendProblem(response, status, code);
        }
        answer(response, contract, bodyOf(result as Result));
        return;
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

/** A write: a session, the JSON body checked by the contract, then the store. */
function writeRoute<Body, Result extends { status: "ok" }>(
  contract: typeof opsProblemReportUpdatesPost | typeof problemReportEscalationsPost,
  unauthenticated: string,
  options: OperatorProblemReportRouteOptions,
  write: (token: string, body: Body) => Promise<Result | Refusal>,
  bodyOf: (result: Result) => unknown,
): Route {
  const input = contract.request.body!;
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  return {
    contract,
    async handle(request, response) {
      // The operator path's code for a missing session, as step 8 answers it.
      if (liveSessionTokenFromCookie(request.headers.cookie) === undefined) {
        return sendProblem(response, 401, unauthenticated);
      }
      const read = await readInstitutionJson(
        request,
        response,
        [],
        contract.request.maxBodyBytes!,
        timeoutMs,
      );
      if (read === null) return;
      if (!Value.Check(input, read.value)) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await write(read.token, read.value as Body);
        if (result.status !== "ok") {
          const [status, code] = refusalOf(contract, result.status, unauthenticated);
          return sendProblem(response, status, code);
        }
        if (answer(response, contract, bodyOf(result as Result))) {
          void options.recordActivity(read.token).catch(() => undefined);
        }
        return;
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

type Ok<K extends keyof OperatorProblemReportInbox> = Extract<
  Awaited<ReturnType<OperatorProblemReportInbox[K]>>,
  { status: "ok" }
>;

/** The four routes over one store; tests pass a fake store. */
export function createOperatorProblemReportRoutes(
  options: OperatorProblemReportRouteOptions,
): Route[] {
  const { store } = options;
  return [
    readRoute(
      opsProblemReportsGet,
      "unauthenticated",
      (token) => store.list(token, OPERATOR_PROBLEM_REPORTS_PAGE),
      (result: Ok<"list">) => ({ reports: result.reports, truncated: result.truncated }),
    ),
    writeRoute(
      opsProblemReportUpdatesPost,
      "unauthenticated",
      options,
      (token, body: { reference: string; state: string; assigneeId: string | null }) =>
        store.update(token, body.reference, body.state, body.assigneeId),
      (result: Ok<"update">) => ({
        reference: result.reference,
        institutionId: result.institutionId,
        state: result.state,
        assigneeId: result.assigneeId,
        stateChangedAt: result.stateChangedAt,
        changed: result.changed,
      }),
    ),
    writeRoute(
      problemReportEscalationsPost,
      "unauthorized",
      options,
      (token, body: { reference: string }) => store.escalate(token, body.reference),
      (result: Ok<"escalate">) => ({
        reference: result.reference,
        escalatedAt: result.escalatedAt,
        changed: result.changed,
      }),
    ),
    readRoute(
      myProblemReportsGet,
      "unauthorized",
      (token) => store.mine(token, MY_PROBLEM_REPORTS_PAGE),
      (result: Ok<"mine">) => ({ reports: result.reports, truncated: result.truncated }),
    ),
  ];
}

/** The four routes over main's application withActor; server/server.ts mounts them. */
export function createOperatorProblemReportRoutesFor(main: { withActor: WithActor }): Route[] {
  return createOperatorProblemReportRoutes({
    store: createOperatorProblemReportInbox(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
