// TEH-54: GET /api/v1/student/assignments/{assignmentId}/submission-contents and
// GET /api/v1/teacher/assignments/{assignmentId}/students/{studentId}/submission-contents
// (contracts student.submission-contents.get and teacher.submission-contents.get):
// what each submission was made of, with the version and the hash of each
// element. The session decides who asks, the database whether the relation
// holds; anyone else, an unknown and a malformed assignment read the same 404
// (C-23). Every answer is checked against its contract before it leaves.
import type { IncomingMessage } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import {
  createSubmissionContentsPort,
  type SubmissionContentsPort,
  type SubmissionContentsResult,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import { reportServerError, requestIdOf, type Route, sendJson, sendProblem } from "../index.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((r) => r.status === 200)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}
const OWN = contractOf("student.submission-contents.get");
const OF_STUDENT = contractOf("teacher.submission-contents.get");

const idOf = (segment: string | undefined) =>
  segment !== undefined && UUID.test(segment) ? segment.toLowerCase() : null;

/** A GET is same-origin or carries no Sec-Fetch-Site. */
function sameOrigin(request: IncomingMessage): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site === undefined || (site.length === 1 && site[0] === "same-origin");
}

export function createSubmissionContentsRoutes(port: SubmissionContentsPort): Route[] {
  const read = (
    { contract, body }: typeof OWN,
    ask: (
      token: string,
      assignmentId: string,
      studentId: string,
    ) => Promise<SubmissionContentsResult>,
  ): Route => ({
    contract,
    async handle(request, response, params) {
      if (!sameOrigin(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const assignmentId = idOf(params?.assignmentId);
      const studentId = contract.path.includes("{studentId}") ? idOf(params?.studentId) : "";
      if (assignmentId === null || studentId === null) {
        return sendProblem(response, 404, "not_found");
      }
      try {
        const result = await ask(token, assignmentId, studentId);
        if (result.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
        if (result.status !== "read") return sendProblem(response, 404, "not_found");
        const value = { submissions: result.submissions };
        if (!Value.Check(body, value)) throw new Error("answer outside the contract");
        sendJson(response, 200, value);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  });
  return [
    read(OWN, (token, assignmentId) => port.read(token, assignmentId)),
    read(OF_STUDENT, (token, assignmentId, studentId) =>
      port.readAsTeacher(token, assignmentId, studentId),
    ),
  ];
}

/** Both routes over main's application withActor. */
export function createSubmissionContentsRoutesFor(main: { withActor: WithActor }): Route[] {
  return createSubmissionContentsRoutes(createSubmissionContentsPort(main.withActor));
}
