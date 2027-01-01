// EF-14: a student's reflection on one submission, with the comment threads it answers.
//
//   GET  /api/v1/student/assignments/{assignmentId}/submission-reflections   student.submission-reflections.get
//   POST the same path                                                      student.submission-reflection.post
//   GET  /api/v1/teacher/assignments/{assignmentId}/students/{studentId}/submission-reflections
//                                                                            teacher.submission-reflections.get
//
// The session decides who asks, the database whether the relation holds; anyone else, an unknown and a
// malformed id read the same 404 (C-23). The origin layer checks a state-changing request before it gets
// here. Every answer is checked against its contract before it leaves; a throw is 503 and is reported.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import {
  createSubmissionReflectionsPort,
  type SubmissionReflectionInput,
  type SubmissionReflectionsPort,
  type SubmissionReflectionsRead,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  type Route,
  sendJson,
  sendProblem,
} from "../index.ts";

const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const success = contract?.responses[0];
  if (contract === undefined || success?.body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body: success.body, status: success.status };
}
const OWN = contractOf("student.submission-reflections.get");
const ADD = contractOf("student.submission-reflection.post");
const OF_STUDENT = contractOf("teacher.submission-reflections.get");
const { body: ADD_BODY, maxBodyBytes: MAX_BODY_BYTES } = ADD.contract.request;
if (ADD_BODY === undefined || MAX_BODY_BYTES === undefined) {
  throw new Error("student.submission-reflection.post declares no body");
}

type Success = typeof OWN;

const idOf = (segment: string | undefined) =>
  segment !== undefined && UUID.test(segment) ? segment.toLowerCase() : null;

/** A GET is same-origin or carries no Sec-Fetch-Site. */
function sameOrigin(request: IncomingMessage): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site === undefined || (site.length === 1 && site[0] === "same-origin");
}

function send(response: ServerResponse, { body, status }: Success, value: unknown): void {
  if (!Value.Check(body, value)) throw new Error("answer outside the contract");
  sendJson(response, status, value);
}

function failed(response: ServerResponse, error: unknown, id: string): void {
  reportServerError("route", error, requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

/** The body the contract accepts, or undefined with the refusal already sent. */
async function inputOf(
  request: IncomingMessage,
  response: ServerResponse,
): Promise<SubmissionReflectionInput | undefined> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    refuse(response, 415, "unsupported_media_type");
    return undefined;
  }
  const raw = await readBodyWithLimit(request, MAX_BODY_BYTES!, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return undefined;
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return undefined;
  }
  if (!Value.Check(ADD_BODY!, json.value)) {
    sendProblem(response, 422, "invalid_input");
    return undefined;
  }
  const { submissionId, text, threadIds, requestKey } = json.value as SubmissionReflectionInput;
  const input = { submissionId, text, threadIds };
  return requestKey === undefined ? input : { ...input, requestKey: requestKey.toLowerCase() };
}

export function createSubmissionReflectionRoutes(port: SubmissionReflectionsPort): Route[] {
  const read = (
    success: Success,
    ask: (
      token: string,
      assignmentId: string,
      studentId: string,
    ) => Promise<SubmissionReflectionsRead>,
  ): Route => ({
    contract: success.contract,
    async handle(request, response, params) {
      if (!sameOrigin(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const assignmentId = idOf(params?.assignmentId);
      const studentId = success.contract.path.includes("{studentId}")
        ? idOf(params?.studentId)
        : "";
      if (assignmentId === null || studentId === null) {
        return sendProblem(response, 404, "not_found");
      }
      try {
        const result = await ask(token, assignmentId, studentId);
        if (result.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
        if (result.status !== "read") return sendProblem(response, 404, "not_found");
        send(response, success, { reflections: result.reflections });
      } catch (error) {
        failed(response, error, success.contract.id);
      }
    },
  });
  const add: Route = {
    contract: ADD.contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      try {
        const input = await inputOf(request, response);
        if (input === undefined) return;
        const assignmentId = idOf(params?.assignmentId);
        if (assignmentId === null) return sendProblem(response, 404, "not_found");
        const result = await port.add(token, assignmentId, input);
        switch (result.status) {
          case "added":
            return send(response, ADD, result.reflection);
          case "unauthorized":
            return sendProblem(response, 401, "unauthorized");
          case "conflict":
            return sendProblem(response, 409, "conflict");
          case "invalid_input":
            return sendProblem(response, 422, "invalid_input");
          default:
            return sendProblem(response, 404, "not_found");
        }
      } catch (error) {
        failed(response, error, ADD.contract.id);
      }
    },
  };
  return [
    read(OWN, (token, assignmentId) => port.read(token, assignmentId)),
    add,
    read(OF_STUDENT, (token, assignmentId, studentId) =>
      port.readAsTeacher(token, assignmentId, studentId),
    ),
  ];
}

/** The three routes over main's application withActor. */
export function createSubmissionReflectionRoutesFor(main: { withActor: WithActor }): Route[] {
  return createSubmissionReflectionRoutes(createSubmissionReflectionsPort(main.withActor));
}
