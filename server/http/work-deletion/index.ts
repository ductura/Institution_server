// ARH-D2 (decision D-299): the trash of a student's drafts and the decided
// deletion of a submitted work. The database decides who may do what; here is
// only the frame of a request and the translation of an answer. The session is
// checked before anything else, and a work that does not exist, one the caller
// may not touch and a malformed id are the same 404.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import { createWorkDeletion, type WithActor, type WorkDeletion } from "../../database/index.ts";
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const REFUSALS: ReadonlyMap<string, readonly [number, string]> = new Map([
  ["unauthenticated", [401, "unauthorized"]],
  ["forbidden", [403, "forbidden"]],
  ["not_found", [404, "not_found"]],
  ["conflict", [409, "conflict"]],
  ["expired", [410, "not_allowed"]],
  ["invalid", [422, "invalid_input"]],
] as const);

type Options = {
  readonly work: WorkDeletion;
  readonly recordActivity: (token: string) => Promise<unknown>;
  readonly bodyTimeoutMs?: number;
};
type PortAnswer = { readonly status: string };

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((response) => response.status === 200)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}

/** The request id in the path in lower case, or null for anything but a UUID. */
function requestIdFromPath(segment: string): string | null {
  return UUID.test(segment) ? segment.toLowerCase() : null;
}

export function createWorkDeletionRoutes(options: Options): Route[] {
  const { work } = options;
  const timeoutMs = options.bodyTimeoutMs ?? INSTITUTION_BODY_TIMEOUT_MS;

  /** Answers with the port's result; a 200 only in the shape of the contract. */
  async function answer(
    response: ServerResponse,
    id: string,
    token: string,
    run: () => Promise<PortAnswer>,
  ): Promise<void> {
    const { body } = contractOf(id);
    try {
      const { status, ...result } = await run();
      const refusal = REFUSALS.get(status);
      if (refusal !== undefined) return sendProblem(response, ...refusal);
      if (status === "ok") {
        if (Value.Check(body, result)) {
          sendJson(response, 200, result);
          void options.recordActivity(token).catch(() => undefined);
          return;
        }
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          id,
        );
      }
    } catch (error) {
      reportServerError("route", error, requestIdOf(response), id);
    }
    return sendProblem(response, 503, "unavailable");
  }

  function read(id: string, run: (token: string) => Promise<PortAnswer>): Route {
    return {
      contract: contractOf(id).contract,
      async handle(request: IncomingMessage, response: ServerResponse) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const site = request.headersDistinct["sec-fetch-site"];
        if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
          return sendProblem(response, 403, "forbidden");
        }
        return answer(response, id, token, () => run(token));
      },
    };
  }

  function write(
    id: string,
    target: (params: Readonly<Record<string, string>> | undefined) => string | null,
    run: (token: string, target: string, body: unknown) => Promise<PortAnswer>,
  ): Route {
    const { contract } = contractOf(id);
    const { body: schema, maxBodyBytes } = contract.request;
    if (schema === undefined || maxBodyBytes === undefined) throw new Error(`no body ${id}`);
    return {
      contract,
      async handle(request, response, params) {
        const input = await readInstitutionJson(request, response, [], maxBodyBytes, timeoutMs);
        if (input === null) return;
        const found = target(params);
        if (found === null) return sendProblem(response, 404, "not_found");
        if (!Value.Check(schema, input.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        return answer(response, id, input.token, () => run(input.token, found, input.value));
      },
    };
  }

  const ofWork = (params: Readonly<Record<string, string>> | undefined) =>
    workIdFromPath(params?.documentId ?? "");
  const ofRequest = (params: Readonly<Record<string, string>> | undefined) =>
    requestIdFromPath(params?.requestId ?? "");

  return [
    write("student.work-trash.post", ofWork, (token, id) => work.trash(token, id)),
    write("student.work-restore.post", ofWork, (token, id) => work.restore(token, id)),
    read("student.trash.get", (token) => work.trashed(token)),
    write("student.work-deletion-request.post", ofWork, (token, id, body) =>
      // The contract was checked: a closed object with one string.
      work.request(token, id, (body as { reason: string }).reason),
    ),
    read("student.deletion-requests.get", (token) => work.own(token)),
    read("institution.deletion-requests.get", (token) => work.pending(token)),
    write("institution.deletion-request-approve.post", ofRequest, (token, id) =>
      work.approve(token, id),
    ),
    write("institution.deletion-request-reject.post", ofRequest, (token, id) =>
      work.reject(token, id),
    ),
  ];
}

/** The routes over the main database. */
export function createWorkDeletionRoutesFor(main: { withActor: WithActor }): Route[] {
  return createWorkDeletionRoutes({
    work: createWorkDeletion(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
