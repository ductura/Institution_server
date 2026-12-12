// NF-N-PRIGOVOR-SRV nf-n-prigovor-srv (Ductus#2071): the student's objection to a published
// assessment of an own graded work, the teacher's answer and the administrator's trail. Migration
// 20261223110000, port ../../database/assessment-objections.
//
//   GET  /api/v1/works/{documentId}/assessment-objections         student.assessment-objections.get
//   POST /api/v1/works/{documentId}/assessment-objections         student.assessment-objection.post
//   GET  /api/v1/teacher/assignments/{assignmentId}/assessment-objections
//                                                                 teacher.assessment-objections.get
//   POST /api/v1/teacher/assignments/{assignmentId}/assessment-objections/{objectionId}/answer
//                                                                 teacher.assessment-objection-answer.post
//   GET  /api/v1/institution/assessment-objection-trail           institution.assessment-objection-trail.get
//
// The HTTP edge only; the rules are the database's. The origin layer checks a state-changing
// request before it gets here. A malformed, refused or unknown id is the same 404 (C-23); a body
// the contract does not accept is 422; a publication that is no longer the latest, an open
// objection or an answered one is 409 conflict; a period that has passed is 409 not_open; a
// trail read by anyone but an administrator is 403. A cross-site read is 403 before anything is
// read. An answer outside the contract, or a throw, is 503 and the throw is reported, never a
// partial answer. The notifications of the kind are listed by ../notifications. No action of the
// teaching record fits an answer (it changes no grade or criterion), so none is recorded.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  type AssessmentObjections,
  createAssessmentObjections,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

type Params = Readonly<Record<string, string>> | undefined;
type Problem = { readonly problem: readonly [number, string] };
type Answer = { readonly body: unknown } | Problem;

const PROBLEMS: ReadonlyMap<string, readonly [number, string]> = new Map([
  ["unauthorized", [401, "unauthorized"]],
  ["forbidden", [403, "forbidden"]],
  ["not_found", [404, "not_found"]],
  ["conflict", [409, "conflict"]],
  ["not_open", [409, "not_open"]],
  ["invalid_input", [422, "invalid_input"]],
]);

function problemOf(status: string): Problem {
  const problem = PROBLEMS.get(status);
  if (problem === undefined) throw new Error(`unexpected assessment objection outcome ${status}`);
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
        if (Value.Check(body, answer.body)) return sendJson(response, status, answer.body);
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

const idOf = (value: string | null | undefined): string | undefined =>
  value !== null && value !== undefined && UUID.test(value) ? value.toLowerCase() : undefined;

/** The query of a page: only before, a UUID; anything else is undefined (422). */
function cursorOf(request: IncomingMessage): { before: string | null } | undefined {
  const query = new URLSearchParams((request.url ?? "").split("?").slice(1).join("?"));
  const before = query.get("before");
  if (query.size > Number(before !== null)) return undefined;
  if (before === null) return { before: null };
  const id = idOf(before);
  return id === undefined ? undefined : { before: id };
}

/** The five routes over one port. */
export function createAssessmentObjectionRoutes(port: AssessmentObjections): Route[] {
  const fileContract = contractOf("student.assessment-objection.post").contract;
  const answerContract = contractOf("teacher.assessment-objection-answer.post").contract;

  const readOwn = route("student.assessment-objections.get", async (request, response, params) => {
    const token = reader(request, response);
    if (token === undefined) return undefined;
    const documentId = workIdFromPath(params?.documentId ?? "");
    if (documentId === null) return problemOf("not_found");
    const result = await port.readOwn(token, documentId);
    if (result.status !== "read") return problemOf(result.status);
    return { body: { window: result.window, objections: result.objections } };
  });

  const file = route("student.assessment-objection.post", async (request, response, params) => {
    const token = writer(request, response);
    if (token === undefined) return undefined;
    const json = await jsonBody(request, response, fileContract.request.maxBodyBytes!);
    if (json === undefined) return undefined;
    if (!Value.Check(fileContract.request.body!, json.value)) return problemOf("invalid_input");
    const documentId = workIdFromPath(params?.documentId ?? "");
    if (documentId === null) return problemOf("not_found");
    const sent = json.value as {
      publicationId: string;
      text: string;
      criterionId?: string | null;
      nodeId?: string | null;
    };
    const result = await port.file(token, {
      documentId,
      publicationId: sent.publicationId.toLowerCase(),
      text: sent.text,
      criterionId: sent.criterionId ?? null,
      nodeId: sent.nodeId === undefined || sent.nodeId === null ? null : sent.nodeId.toLowerCase(),
    });
    if (result.status !== "filed") return problemOf(result.status);
    return { body: { objection: result.objection } };
  });

  const list = route("teacher.assessment-objections.get", async (request, response, params) => {
    const token = reader(request, response);
    if (token === undefined) return undefined;
    const assignmentId = idOf(params?.assignmentId);
    if (assignmentId === undefined) return problemOf("not_found");
    const result = await port.listForTeacher(token, assignmentId);
    if (result.status !== "read") return problemOf(result.status);
    return { body: { objections: result.objections } };
  });

  const answer = route(
    "teacher.assessment-objection-answer.post",
    async (request, response, params) => {
      const token = writer(request, response);
      if (token === undefined) return undefined;
      const json = await jsonBody(request, response, answerContract.request.maxBodyBytes!);
      if (json === undefined) return undefined;
      if (!Value.Check(answerContract.request.body!, json.value)) {
        return problemOf("invalid_input");
      }
      const assignmentId = idOf(params?.assignmentId);
      const objectionId = idOf(params?.objectionId);
      if (assignmentId === undefined || objectionId === undefined) return problemOf("not_found");
      const sent = json.value as
        | { outcome: "answered"; text: string }
        | { outcome: "corrected"; text: string; correctedPublicationId: string };
      const result = await port.answer(token, {
        assignmentId,
        objectionId,
        outcome: sent.outcome,
        text: sent.text,
        correctedPublicationId:
          sent.outcome === "corrected" ? sent.correctedPublicationId.toLowerCase() : null,
      });
      if (result.status !== "answered") return problemOf(result.status);
      return { body: { objection: result.objection } };
    },
  );

  const trail = route("institution.assessment-objection-trail.get", async (request, response) => {
    const token = reader(request, response);
    if (token === undefined) return undefined;
    const cursor = cursorOf(request);
    if (cursor === undefined) return problemOf("invalid_input");
    const result = await port.trail(token, cursor.before);
    if (result.status !== "read") return problemOf(result.status);
    return { body: { events: result.events, nextBefore: result.nextBefore } };
  });

  return [readOwn, file, list, answer, trail];
}

/** The routes over main's application withActor. */
export function createAssessmentObjectionRoutesFor(main: { withActor: WithActor }): Route[] {
  return createAssessmentObjectionRoutes(createAssessmentObjections(main.withActor));
}
