// NF-O-DNEVNIK-SRV (Ductus#2071): the log of the operator's actions across
// every institution, the reads over one store.
//   GET /api/v1/ops/operator-actions[?institutionId=]  the operator reads every
//       row or one institution's. Operator path: step 3 (network) and step 8
//       (operator list, second factor) let only an operator reach it, and the
//       database refuses any account without an operator row in force (403).
//   GET /api/v1/institution/operator-actions  a confirmed administrator reads
//       the rows of its own institution (the session's, never an input).
//   GET /api/v1/ops/operator-actions-v2 and
//   GET /api/v1/institution/operator-actions-v2 (ARH-S9d)  the same two reads
//       over every action the log holds; the first two keep their closed list.
// The handlers add the same-origin read, the query check and the mapping; an
// answer outside the contract, or a throw, is 503 and the throw is reported.
// The log is written only by the database's definer function and by the
// trigger on the operator's journal; no route here writes it.
import { Value } from "@sinclair/typebox/value";

import {
  institutionOperatorActionsGet,
  institutionOperatorActionsSecondGet,
  OPERATOR_ACTIONS_PAGE,
  opsOperatorActionsGet,
  opsOperatorActionsSecondGet,
} from "../../contracts/index.ts";
import {
  createOperatorActionLog,
  type OperatorActionLog,
  type OperatorActionLogRefusal,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

type RouteContract =
  | typeof opsOperatorActionsGet
  | typeof institutionOperatorActionsGet
  | typeof opsOperatorActionsSecondGet
  | typeof institutionOperatorActionsSecondGet;
type Request = Parameters<Route["handle"]>[0];
type Response = Parameters<Route["handle"]>[1];
type Page = Extract<
  Awaited<ReturnType<OperatorActionLog["read"] | OperatorActionLog["readSecond"]>>,
  { status: "ok" }
>;

export type OperatorActionLogOptions = {
  readonly store: OperatorActionLog;
};

/** The refusals of the store as the contract names them; anything else is 503. */
function refusalOf(
  status: OperatorActionLogRefusal["status"],
  contract: RouteContract,
  unauthenticated: string,
): readonly [number, string] {
  const mapped: readonly [number, string] =
    status === "unauthenticated"
      ? [401, unauthenticated]
      : status === "forbidden"
        ? [403, "forbidden"]
        : status === "not_found"
          ? [404, "not_found"]
          : status === "invalid"
            ? [422, "invalid_input"]
            : [503, "unavailable"];
  // A refusal the contract of this route does not name is a fault.
  return contract.errors.some((entry) => entry.status === mapped[0])
    ? mapped
    : [503, "unavailable"];
}

/** Only a same-origin read (or none, from a client that sends no header) passes. */
function crossSite(request: Request): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site !== undefined && (site.length !== 1 || site[0] !== "same-origin");
}

/**
 * The query as one value per name, or undefined when a name repeats (422).
 * Without a "?" it is empty.
 */
function queryOf(target: string): Record<string, string> | undefined {
  const queryAt = target.indexOf("?");
  if (queryAt < 0) return {};
  const out: Record<string, string> = {};
  for (const [name, value] of new URLSearchParams(target.slice(queryAt + 1))) {
    if (Object.hasOwn(out, name)) return undefined;
    out[name] = value;
  }
  return out;
}

function route(
  contract: RouteContract,
  unauthenticated: string,
  read: (token: string, query: Record<string, string>) => Promise<Page | OperatorActionLogRefusal>,
): Route {
  const querySchema = contract.request.query!;
  const answerSchema = contract.responses[0]!.body!;
  return {
    contract,
    async handle(request, response) {
      if (crossSite(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, unauthenticated);
      const query = queryOf(request.url ?? "");
      if (query === undefined || !Value.Check(querySchema, query)) {
        return sendProblem(response, 422, "invalid_input");
      }
      try {
        const result = await read(token, query);
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status, contract, unauthenticated);
          return sendProblem(response, status, code);
        }
        const body = { entries: result.entries, truncated: result.truncated };
        if (Value.Check(answerSchema, body)) return sendJson(response, 200, body);
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          contract.id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

/** The four reads over one store; tests pass a fake store. */
export function createOperatorActionRoutes(options: OperatorActionLogOptions): Route[] {
  const { store } = options;
  return [
    route(opsOperatorActionsGet, "unauthenticated", (token, query) =>
      store.read(token, query.institutionId ?? null, OPERATOR_ACTIONS_PAGE),
    ),
    route(institutionOperatorActionsGet, "unauthorized", (token) =>
      store.readInstitution(token, OPERATOR_ACTIONS_PAGE),
    ),
    route(opsOperatorActionsSecondGet, "unauthenticated", (token, query) =>
      store.readSecond(token, query.institutionId ?? null, OPERATOR_ACTIONS_PAGE),
    ),
    route(institutionOperatorActionsSecondGet, "unauthorized", (token) =>
      store.readInstitutionSecond(token, OPERATOR_ACTIONS_PAGE),
    ),
  ];
}

/** The four reads over main's application withActor; server/server.ts mounts them. */
export function createOperatorActionRoutesFor(main: { withActor: WithActor }): Route[] {
  return createOperatorActionRoutes({ store: createOperatorActionLog(main.withActor) });
}
