// STU-PRODUZENJE-ZAHTJEV, ARH-E1: the seven routes of a student's request for a longer deadline
// or a late exception (student.extension-requests.get, student.extension-requests-second.get,
// student.extension-request.post, student.extension-request.delete,
// teacher.extension-requests.get, teacher.extension-requests-second.get,
// teacher.extension-request-decision.post). The lists that are not -second, and a change whose body
// names no kind, answer as before ARH-E1b: extensions only, no kind and no exceptionId. The HTTP
// edge only; the rules are the database's (server/database/deadline-extensions/extension-requests,
// migrations 20261223010000 and 20261226480000). The origin layer checks a state-changing request
// before it gets here. A malformed, refused or unknown id is the same 404 (C-23); a body the
// contract does not accept is 422; an open request, or a request that is no longer pending, is 409
// conflict; a deadline that has passed or none is 409 not_open; an answer outside the contract, or
// a throw, is 503 and the throw is reported, never a partial answer.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import type { ExtensionRequests } from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  NO_TEACHING_RECORD,
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
  type TeachingRecord,
} from "../index.ts";

const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

type Params = Readonly<Record<string, string>> | undefined;
type Problem = { readonly problem: readonly [number, string] };
/** An answer of the contract; `after` runs once it is sent (KONZ-NASTAVA-SRV: the action record). */
type Answer = { readonly body: unknown; readonly after?: () => void } | Problem;

const PROBLEMS: ReadonlyMap<string, readonly [number, string]> = new Map([
  ["unauthorized", [401, "unauthorized"]],
  ["not_found", [404, "not_found"]],
  ["conflict", [409, "conflict"]],
  ["not_open", [409, "not_open"]],
  ["invalid_input", [422, "invalid_input"]],
]);

function problemOf(status: string): Problem {
  const problem = PROBLEMS.get(status);
  if (problem === undefined) throw new Error(`unexpected deadline request outcome ${status}`);
  return { problem };
}

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const success = contract?.responses[0];
  if (contract === undefined || success?.body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body: success.body, status: success.status };
}

/** A route whose answer is checked against its contract; a throw or a stray answer is 503. */
function route(
  id: string,
  respond: (
    request: IncomingMessage,
    response: ServerResponse,
    params: Params,
  ) => Promise<Answer | undefined>,
): Route {
  const { contract, body, status } = contractOf(id);
  return {
    contract,
    async handle(request, response, params) {
      try {
        const answer = await respond(request, response, params);
        if (answer === undefined) return;
        if ("problem" in answer) return sendProblem(response, ...answer.problem);
        if (Value.Check(body, answer.body)) {
          sendJson(response, status, answer.body);
          answer.after?.();
          return;
        }
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          id,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };
}

/** The session of a read, or a refusal already sent; a cross-site read is 403. */
function reader(request: IncomingMessage, response: ServerResponse): string | undefined {
  const site = request.headersDistinct["sec-fetch-site"];
  if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
    sendProblem(response, 403, "forbidden");
    return undefined;
  }
  const token = liveSessionTokenFromCookie(request.headers.cookie);
  if (token === undefined) sendProblem(response, 401, "unauthorized");
  return token;
}

/** The session of a change, or a refusal already sent. */
function writer(request: IncomingMessage, response: ServerResponse): string | undefined {
  const token = liveSessionTokenFromCookie(request.headers.cookie);
  if (token === undefined) refuse(response, 401, "unauthorized");
  return token;
}

/** The JSON body of a change, or a refusal already sent. */
async function jsonBody(
  request: IncomingMessage,
  response: ServerResponse,
  maxBytes: number,
): Promise<{ value: unknown } | undefined> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    refuse(response, 415, "unsupported_media_type");
    return undefined;
  }
  const raw = await readBodyWithLimit(request, maxBytes, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return undefined;
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return undefined;
  }
  return { value: json.value };
}

/** A change without a body: anything sent is refused unread. */
async function noBody(request: IncomingMessage, response: ServerResponse): Promise<boolean> {
  const raw = await readBodyWithLimit(request, 0, BODY_TIMEOUT_MS);
  if (raw.ok) return true;
  refuse(response, raw.status, raw.reason);
  return false;
}

const idOf = (params: Params, name: string): string | undefined => {
  const id = params?.[name] ?? "";
  return UUID.test(id) ? id.toLowerCase() : undefined;
};

/** The seven extension request routes over one port. */
export function createExtensionRequestRoutes(
  port: ExtensionRequests,
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  const askContract = contractOf("student.extension-request.post").contract;
  const decideContract = contractOf("teacher.extension-request-decision.post").contract;

  type List = (
    token: string,
    assignmentId: string,
  ) => Promise<
    { readonly status: "read"; readonly requests: readonly unknown[] } | { readonly status: string }
  >;
  /** A list of requests over one read of the port. */
  const listRoute = (id: string, read: List) =>
    route(id, async (request, response, params) => {
      const token = reader(request, response);
      if (token === undefined) return undefined;
      const assignmentId = idOf(params, "assignmentId");
      if (assignmentId === undefined) return problemOf("not_found");
      const result = await read(token, assignmentId);
      if (!("requests" in result)) return problemOf(result.status);
      return { body: { requests: result.requests } };
    });
  const listOwn = listRoute("student.extension-requests.get", port.listOwn);
  const listOwnBoth = listRoute("student.extension-requests-second.get", port.listOwnOfBothKinds);
  const list = listRoute("teacher.extension-requests.get", port.list);
  const listBoth = listRoute("teacher.extension-requests-second.get", port.listOfBothKinds);

  const ask = route("student.extension-request.post", async (request, response, params) => {
    const token = writer(request, response);
    if (token === undefined) return undefined;
    const json = await jsonBody(request, response, askContract.request.maxBodyBytes!);
    if (json === undefined) return undefined;
    if (!Value.Check(askContract.request.body!, json.value)) return problemOf("invalid_input");
    const assignmentId = idOf(params, "assignmentId");
    if (assignmentId === undefined) return problemOf("not_found");
    const sent = json.value as {
      reasonId: string;
      note: string;
      proposedAt: string;
      kind?: string;
      requestKey?: string;
    };
    const result = await port.ask(token, {
      assignmentId,
      kind: sent.kind,
      requestKey: sent.requestKey,
      reasonId: sent.reasonId,
      note: sent.note,
      proposedAt: sent.proposedAt,
    });
    if (result.status !== "created") return problemOf(result.status);
    return { body: { request: result.request } };
  });

  const withdraw = route("student.extension-request.delete", async (request, response, params) => {
    const token = writer(request, response);
    if (token === undefined || !(await noBody(request, response))) return undefined;
    const assignmentId = idOf(params, "assignmentId");
    const requestId = idOf(params, "requestId");
    if (assignmentId === undefined || requestId === undefined) return problemOf("not_found");
    const result = await port.withdraw(token, assignmentId, requestId);
    if (result.status !== "withdrawn") return problemOf(result.status);
    return { body: { request: result.request } };
  });

  const decide = route(
    "teacher.extension-request-decision.post",
    async (request, response, params) => {
      const token = writer(request, response);
      if (token === undefined) return undefined;
      const json = await jsonBody(request, response, decideContract.request.maxBodyBytes!);
      if (json === undefined) return undefined;
      if (!Value.Check(decideContract.request.body!, json.value)) {
        return problemOf("invalid_input");
      }
      const assignmentId = idOf(params, "assignmentId");
      const requestId = idOf(params, "requestId");
      if (assignmentId === undefined || requestId === undefined) return problemOf("not_found");
      const sent = json.value as {
        decision: "approve" | "decline";
        reasonId?: string;
        response?: string;
        kind?: string;
      };
      const result = await port.decide(token, {
        assignmentId,
        requestId,
        kind: sent.kind,
        decision: sent.decision,
        reasonId: sent.decision === "approve" ? (sent.reasonId ?? null) : null,
        response: sent.response ?? null,
      });
      if (result.status !== "decided") return problemOf(result.status);
      return {
        body: { request: result.request },
        // KONZ-NASTAVA-SRV: an approved request moves the due date; a declined one moves nothing.
        after: () => {
          if (sent.decision === "approve") {
            recordTeaching(token, response, "deadline_changed", "assignment", assignmentId);
          }
        },
      };
    },
  );

  return [listOwn, listOwnBoth, ask, withdraw, list, listBoth, decide];
}
