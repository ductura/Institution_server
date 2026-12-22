// NF-O-ALARMI-SRV (Ductus#2064): the operator's board of alarms and incidents,
// six routes over one store.
//   GET  /api/v1/ops/alarms                    the alarms, open first
//   POST /api/v1/ops/alarms/acknowledgments    the operator acknowledges one
//   GET  /api/v1/ops/incidents                 the incidents and the journal
//   POST /api/v1/ops/incidents                 the operator opens an incident
//   POST /api/v1/ops/incidents/updates         the operator updates one
//       Operator paths: step 3 (network) and step 8 (operator list, second
//       factor) let only an operator reach these handlers, and the database
//       refuses any account without an operator row in force (403).
//   GET  /api/v1/service-notices               the public messages for the
//       caller's own institution and for all; any account with a session.
// The handlers add the same-origin read, the body check and the mapping; an
// answer outside the contract, or a throw, is 503 and the throw is reported.
// Every acknowledgment, opening and update is already in the database's own
// journal (audit.ops_journal), written in the same transaction; each runs
// through the operator trail too (SIG-OPERATER-TRAG), one admin.action record
// of the log service with the outcome, and runs not at all when that record
// cannot be made.
import { Value } from "@sinclair/typebox/value";

import {
  OPS_BOARD_PAGE,
  opsAlarmAcknowledgmentsPost,
  opsAlarmsGet,
  opsIncidentsGet,
  opsIncidentsPost,
  opsIncidentUpdatesPost,
  serviceNoticesGet,
} from "../../contracts/index.ts";
import {
  createOpsAlarmBoard,
  type OpsAlarmBoard,
  type OpsBoardRefusal,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  INSTITUTION_BODY_TIMEOUT_MS,
  readInstitutionJson,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type OperatorTrail,
  type Route,
} from "../index.ts";

type RouteContract =
  | typeof opsAlarmsGet
  | typeof opsAlarmAcknowledgmentsPost
  | typeof opsIncidentsGet
  | typeof opsIncidentsPost
  | typeof opsIncidentUpdatesPost
  | typeof serviceNoticesGet;

type Request = Parameters<Route["handle"]>[0];
type Response = Parameters<Route["handle"]>[1];

export type OpsAlarmBoardOptions = {
  readonly store: OpsAlarmBoard;
  /** The operator trail every write runs through (SIG-OPERATER-TRAG). */
  readonly trail: OperatorTrail;
  /** For tests: how long a body may take. */
  readonly timeoutMs?: number;
};

/** The refusals of the store as the contract names them; anything else is 503. */
function refusalOf(
  status: OpsBoardRefusal["status"],
  allowed: readonly number[],
  unauthenticated = "unauthenticated",
): readonly [number, string] {
  const mapped: readonly [number, string] =
    status === "unauthenticated"
      ? [401, unauthenticated]
      : status === "forbidden"
        ? [403, "forbidden"]
        : status === "not_found"
          ? [404, "not_found"]
          : status === "conflict"
            ? [409, "conflict"]
            : status === "invalid"
              ? [422, "invalid_input"]
              : [503, "unavailable"];
  // A refusal the contract of this route does not name is a fault.
  return allowed.includes(mapped[0]) ? mapped : [503, "unavailable"];
}

const statusesOf = (contract: RouteContract): number[] =>
  contract.errors.map((entry) => entry.status);

/** Only a same-origin read (or none, from a client that sends no header) passes. */
function crossSite(request: Request): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site !== undefined && (site.length !== 1 || site[0] !== "same-origin");
}

function hasQuery(target: string): boolean {
  const queryAt = target.indexOf("?");
  return queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0;
}

function answer(response: Response, contract: RouteContract, body: unknown): void {
  if (Value.Check(contract.responses[0]!.body!, body)) {
    sendJson(response, 200, body);
    return;
  }
  reportServerError(
    "route",
    new Error("answer outside the contract"),
    requestIdOf(response),
    contract.id,
  );
  sendProblem(response, 503, "unavailable");
}

/** A read without a body: same origin, a session, no query, then the store. */
function readRoute(
  contract: typeof opsAlarmsGet | typeof opsIncidentsGet | typeof serviceNoticesGet,
  unauthenticated: string,
  read: (token: string) => Promise<{ status: "ok" } | OpsBoardRefusal>,
  bodyOf: (result: never) => unknown,
): Route {
  const allowed = statusesOf(contract);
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
          const [status, code] = refusalOf(result.status, allowed, unauthenticated);
          return sendProblem(response, status, code);
        }
        return answer(response, contract, bodyOf(result as never));
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

/** A write: a session, the JSON body checked by the contract, then the store. */
function writeRoute<Body>(
  contract:
    typeof opsAlarmAcknowledgmentsPost | typeof opsIncidentsPost | typeof opsIncidentUpdatesPost,
  options: OpsAlarmBoardOptions,
  action: string,
  write: (token: string, body: Body) => Promise<{ status: "ok" } | OpsBoardRefusal>,
  bodyOf: (result: never) => unknown,
): Route {
  const input = contract.request.body!;
  const allowed = statusesOf(contract);
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  return {
    contract,
    async handle(request, response) {
      // Step 8 answers a missing session before the route; the route keeps
      // the operator path's code for the same case.
      if (liveSessionTokenFromCookie(request.headers.cookie) === undefined) {
        return sendProblem(response, 401, "unauthenticated");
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
        const traced = await options.trail(
          read.token,
          response,
          { accountKind: "operator", action },
          () => write(read.token, read.value as Body),
          (result) => result.status === "ok",
        );
        if ("refused" in traced) {
          return traced.refused === 401
            ? sendProblem(response, 401, "unauthenticated")
            : sendProblem(response, 503, "unavailable");
        }
        const result = traced.ran;
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status, allowed);
          return sendProblem(response, status, code);
        }
        return answer(response, contract, bodyOf(result as never));
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

type Incident = Extract<Awaited<ReturnType<OpsAlarmBoard["open"]>>, { status: "ok" }>;

/** The six routes over one store; tests pass a fake store. */
export function createOpsAlarmBoardRoutes(options: OpsAlarmBoardOptions): Route[] {
  const { store } = options;
  return [
    readRoute(
      opsAlarmsGet,
      "unauthenticated",
      (token) => store.alarms(token, OPS_BOARD_PAGE),
      (result: Extract<Awaited<ReturnType<OpsAlarmBoard["alarms"]>>, { status: "ok" }>) => ({
        alarms: result.alarms,
        truncated: result.truncated,
      }),
    ),
    writeRoute<{ alarmId: string }>(
      opsAlarmAcknowledgmentsPost,
      options,
      "acknowledge_alarm",
      (token, body) => store.acknowledge(token, body.alarmId),
      (result: Extract<Awaited<ReturnType<OpsAlarmBoard["acknowledge"]>>, { status: "ok" }>) => ({
        alarmId: result.alarmId,
        acknowledgedAt: result.acknowledgedAt,
        acknowledgedBy: result.acknowledgedBy,
        changed: result.changed,
      }),
    ),
    readRoute(
      opsIncidentsGet,
      "unauthenticated",
      (token) => store.incidents(token, OPS_BOARD_PAGE),
      (result: Extract<Awaited<ReturnType<OpsAlarmBoard["incidents"]>>, { status: "ok" }>) => ({
        incidents: result.incidents,
        journal: result.journal,
        truncated: result.truncated,
      }),
    ),
    writeRoute<Parameters<OpsAlarmBoard["open"]>[1]>(
      opsIncidentsPost,
      options,
      "open_incident",
      (token, body) => store.open(token, { ...body, requestKey: body.requestKey?.toLowerCase() }),
      (result: Incident) => result.incident,
    ),
    writeRoute<Parameters<OpsAlarmBoard["update"]>[1]>(
      opsIncidentUpdatesPost,
      options,
      "update_incident",
      (token, body) => store.update(token, { ...body, requestKey: body.requestKey?.toLowerCase() }),
      (result: Incident) => result.incident,
    ),
    readRoute(
      serviceNoticesGet,
      "unauthorized",
      (token) => store.notices(token),
      (result: Extract<Awaited<ReturnType<OpsAlarmBoard["notices"]>>, { status: "ok" }>) => ({
        notices: result.notices,
      }),
    ),
  ];
}

/** The six routes over main's application withActor; server/server.ts mounts them. */
export function createOpsAlarmBoardRoutesFor(
  main: { withActor: WithActor },
  options: Omit<OpsAlarmBoardOptions, "store">,
): Route[] {
  return createOpsAlarmBoardRoutes({ ...options, store: createOpsAlarmBoard(main.withActor) });
}
