// NF-S-PRODULJ-SRV: the five routes of a student's request for a longer deadline or a late
// submission (student.deadline-requests.get, student.deadline-request.post,
// student.deadline-request.delete, teacher.deadline-requests.get,
// teacher.deadline-request-decision.post). The HTTP edge only; the rules are the database's
// (server/database/deadline-requests, migration 20261221860000). The origin layer checks a
// state-changing request before it gets here. A malformed, refused or unknown id is the same 404
// (C-23); a body the contract does not accept is 422; a pending request of the kind or a request
// that is no longer pending is 409; an answer outside the contract, or a throw, is 503 and the
// throw is reported, never a partial answer.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import type { DeadlineRequests } from "../../database/index.ts";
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

/** The five request routes over one port. */
export function createDeadlineRequestRoutes(
  port: DeadlineRequests,
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  const askContract = contractOf("student.deadline-request.post").contract;
  const decideContract = contractOf("teacher.deadline-request-decision.post").contract;

  const listOwn = route("student.deadline-requests.get", async (request, response, params) => {
    const token = reader(request, response);
    if (token === undefined) return undefined;
    const assignmentId = idOf(params, "assignmentId");
    if (assignmentId === undefined) return problemOf("not_found");
    const result = await port.listOwn(token, assignmentId);
    if (result.status !== "read") return problemOf(result.status);
    return { body: { requests: result.requests } };
  });

  const ask = route("student.deadline-request.post", async (request, response, params) => {
    const token = writer(request, response);
    if (token === undefined) return undefined;
    const json = await jsonBody(request, response, askContract.request.maxBodyBytes!);
    if (json === undefined) return undefined;
    if (!Value.Check(askContract.request.body!, json.value)) return problemOf("invalid_input");
    const assignmentId = idOf(params, "assignmentId");
    if (assignmentId === undefined) return problemOf("not_found");
    const sent = json.value as { kind: string; proposedAt: string; reason: string };
    const result = await port.ask(token, {
      assignmentId,
      kind: sent.kind,
      proposedAt: sent.proposedAt,
      reason: sent.reason,
    });
    if (result.status !== "created") return problemOf(result.status);
    return { body: { request: result.request } };
  });

  const withdraw = route("student.deadline-request.delete", async (request, response, params) => {
    const token = writer(request, response);
    if (token === undefined || !(await noBody(request, response))) return undefined;
    const assignmentId = idOf(params, "assignmentId");
    const requestId = idOf(params, "requestId");
    if (assignmentId === undefined || requestId === undefined) return problemOf("not_found");
    const result = await port.withdraw(token, assignmentId, requestId);
    if (result.status !== "withdrawn") return problemOf(result.status);
    return { body: { request: result.request } };
  });

  const list = route("teacher.deadline-requests.get", async (request, response, params) => {
    const token = reader(request, response);
    if (token === undefined) return undefined;
    const assignmentId = idOf(params, "assignmentId");
    if (assignmentId === undefined) return problemOf("not_found");
    const result = await port.list(token, assignmentId);
    if (result.status !== "read") return problemOf(result.status);
    return { body: { requests: result.requests } };
  });

  const decide = route(
    "teacher.deadline-request-decision.post",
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
      };
      const result = await port.decide(token, {
        assignmentId,
        requestId,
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

  return [listOwn, ask, withdraw, list, decide];
}
