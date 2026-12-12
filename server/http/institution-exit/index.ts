// PRAVO-IZVOZ-USTANOVA, plan M10.6-P02 (Ductus#2071 c.7641121757): the
// operator's routes of an institution's exit.
//   GET  /api/v1/ops/institution-exits        the operator's list
//   POST /api/v1/ops/institution-exits        the operator records the written request
//   POST /api/v1/ops/institution-exits/runs   the operator starts the export (202)
// Operator paths: step 3 (network) and step 8 (operator list, second factor)
// let only an operator reach these handlers, and the database refuses any
// account without an operator row in force (403). The handlers add the
// same-origin read, the body check and the mapping; an answer outside the
// contract, or a throw, is 503 and the throw is reported. The run answers
// 202 as soon as the exit is running; the job (job.ts) then writes the
// package to the private exit directory and finishes the exit itself.
import { Value } from "@sinclair/typebox/value";

import {
  INSTITUTION_EXITS_PAGE,
  opsInstitutionExitRunsPost,
  opsInstitutionExitsGet,
  opsInstitutionExitsPost,
} from "../../contracts/index.ts";
import {
  createInstitutionExitStore,
  type InstitutionExitRow,
  type InstitutionExitStore,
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
  type Route,
} from "../index.ts";

import { runInstitutionExit, type InstitutionExitJobResult } from "./job.ts";
import {
  institutionExitDirectory,
  institutionExitStorage,
  isInstitutionExitDirectory,
  type InstitutionExitStorage,
} from "./storage.ts";

export {
  institutionExitDirectory,
  institutionExitStorage,
  isInstitutionExitDirectory,
  type InstitutionExitStorage,
} from "./storage.ts";
export { classFile, runInstitutionExit, type InstitutionExitJobResult } from "./job.ts";

type RouteContract =
  | typeof opsInstitutionExitsGet
  | typeof opsInstitutionExitsPost
  | typeof opsInstitutionExitRunsPost;

export type InstitutionExitRouteOptions = {
  readonly store: InstitutionExitStore;
  /** The private exit directory; without it no run starts (503). */
  readonly storage?: InstitutionExitStorage;
  /** For tests: each started job, to await its end. */
  readonly onJob?: (job: Promise<InstitutionExitJobResult>) => void;
  /** For tests: the clock of the manifest. */
  readonly now?: () => Date;
  /** For tests: how long a body may take. */
  readonly timeoutMs?: number;
  /** For tests: rows per page of the reader. */
  readonly pageSize?: number;
};

/** The refusals of the store as the contract names them; anything else is 503. */
function refusalOf(status: string): readonly [number, string] {
  switch (status) {
    case "unauthenticated":
      return [401, "unauthenticated"];
    case "forbidden":
      return [403, "forbidden"];
    case "not_found":
      return [404, "not_found"];
    case "conflict":
      return [409, "conflict"];
    case "invalid":
      return [422, "invalid_input"];
    default:
      return [503, "unavailable"];
  }
}

/** Only a same-origin read (or none, from a client that sends no header) passes. */
function crossSite(request: Parameters<Route["handle"]>[0]): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site !== undefined && (site.length !== 1 || site[0] !== "same-origin");
}

function hasQuery(target: string): boolean {
  const queryAt = target.indexOf("?");
  return queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0;
}

/** The exit as the contract names it: named fields only, never the row object itself. */
const exitBody = (exit: InstitutionExitRow) => ({
  exitId: exit.exitId,
  institutionId: exit.institutionId,
  writtenRequestRef: exit.writtenRequestRef,
  recipientLabel: exit.recipientLabel,
  state: exit.state,
  requestedBy: exit.requestedBy,
  requestedAt: exit.requestedAt,
  startedAt: exit.startedAt,
  finishedAt: exit.finishedAt,
  manifestSha256: exit.manifestSha256,
  failureCode: exit.failureCode,
});

function answer(
  response: Parameters<Route["handle"]>[1],
  contract: RouteContract,
  body: Record<string, unknown>,
): boolean {
  const success = contract.responses[0]!;
  if (Value.Check(success.body!, body)) {
    sendJson(response, success.status, body);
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

function listRoute({ store }: InstitutionExitRouteOptions): Route {
  const contract = opsInstitutionExitsGet;
  return {
    contract,
    async handle(request, response) {
      if (crossSite(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthenticated");
      if (hasQuery(request.url ?? "")) return sendProblem(response, 422, "invalid_input");
      try {
        const result = await store.list(token, INSTITUTION_EXITS_PAGE);
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status);
          return sendProblem(response, status, code);
        }
        answer(response, contract, {
          exits: result.exits.map(exitBody),
          truncated: result.truncated,
        });
        return;
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

function requestRoute(options: InstitutionExitRouteOptions): Route {
  const contract = opsInstitutionExitsPost;
  const input = contract.request.body!;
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
      const body = read.value as {
        institutionId: string;
        writtenRequestRef: string;
        recipientLabel: string;
      };
      try {
        const result = await options.store.request(read.token, {
          institutionId: body.institutionId,
          writtenRequestRef: body.writtenRequestRef,
          recipientLabel: body.recipientLabel,
        });
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status);
          return sendProblem(response, status, code);
        }
        answer(response, contract, { exit: exitBody(result.exit) });
        return;
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

function runRoute(options: InstitutionExitRouteOptions): Route {
  const contract = opsInstitutionExitRunsPost;
  const input = contract.request.body!;
  const timeoutMs = options.timeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;
  return {
    contract,
    async handle(request, response) {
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
      // Without the private directory a run could only fail: nothing starts.
      const storage = options.storage;
      if (storage === undefined) return sendProblem(response, 503, "unavailable");
      const { exitId } = read.value as { exitId: string };
      try {
        const result = await options.store.start(read.token, exitId);
        if (result.status !== "ok") {
          const [status, code] = refusalOf(result.status);
          return sendProblem(response, status, code);
        }
        answer(response, contract, { exit: exitBody(result.exit) });
        // The job runs after the answer, whatever the answer was: the exit is
        // running in the database and only the job finishes it.
        const job = runInstitutionExit({
          store: options.store,
          storage,
          token: read.token,
          exit: result.exit,
          ...(options.now === undefined ? {} : { now: options.now }),
          ...(options.pageSize === undefined ? {} : { pageSize: options.pageSize }),
        });
        options.onJob?.(job);
        void job.then((done) => {
          if (done.outcome !== "ready") {
            reportServerError(
              "route",
              new Error(`institution exit ${done.outcome}`),
              requestIdOf(response),
              contract.id,
            );
          }
        });
        return;
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

/** The three routes over one store; tests pass a fake store and storage. */
export function createInstitutionExitRoutes(options: InstitutionExitRouteOptions): Route[] {
  return [listRoute(options), requestRoute(options), runRoute(options)];
}

/**
 * The three routes over main's application withActor and the private exit
 * directory (DUCTURA_INSTITUTION_EXIT_DIRECTORY; under .local in development
 * and test; none elsewhere: no run starts); server/server.ts mounts them.
 */
export function createInstitutionExitRoutesFor(
  main: { withActor: WithActor },
  env: NodeJS.ProcessEnv,
  root: string,
): Route[] {
  const directory = institutionExitDirectory(env, root);
  return createInstitutionExitRoutes({
    store: createInstitutionExitStore(main.withActor),
    ...(isInstitutionExitDirectory(directory)
      ? { storage: institutionExitStorage(directory) }
      : {}),
  });
}
