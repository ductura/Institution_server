// SRV-ED-PROFIL-ALATI (ED-CIJELI B64, Ductus#2063; docs/contracts/profile-tools-v1.md): the extra
// editor tools of an assignment's profile.
//
//   GET and PUT /api/v1/teacher/assignments/{assignmentId}/profile-tools  the teacher of the assignment
//   GET /api/v1/student/assignments/{assignmentId}/profile-tools          the student of the assignment
//
// The session decides who asks; the database decides the relation (C-23). Anyone else, an unknown and
// a malformed assignment read the same 404. Every answer is checked against its contract before it
// leaves.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../contracts/index.ts";
import {
  createProfileToolsPort,
  type ProfileToolsPort,
  type ProfileToolsSetting,
  type StudentProfileTools,
  type WithActor,
} from "../database/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";

import { reportServerError } from "./error-catalog.ts";
import { readBodyWithLimit } from "./mutation-request.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { parseJson } from "./request-json.ts";
import { type Route, sendJson } from "./router.ts";
import { refuse } from "./security-headers.ts";

const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((r) => r.status === 200)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}
const READ = contractOf("teacher.assignment-profile-tools.get");
const SET = contractOf("teacher.assignment-profile-tools.put");
const STUDENT = contractOf("student.assignment-profile-tools.get");

const idOf = (segment: string | undefined) =>
  segment !== undefined && UUID.test(segment) ? segment.toLowerCase() : null;

/** The outcome of the port on the wire: 401, 404, 422, else the checked answer. */
function send(
  response: ServerResponse,
  { contract, body }: typeof READ,
  result: ProfileToolsSetting | StudentProfileTools,
  answerOf: (
    read: Extract<ProfileToolsSetting | StudentProfileTools, { status: "read" }>,
  ) => unknown,
): void {
  if (result.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
  if (result.status === "invalid_input") return sendProblem(response, 422, "invalid_input");
  if (result.status !== "read") return sendProblem(response, 404, "not_found");
  const answer = answerOf(result);
  if (Value.Check(body, answer)) return sendJson(response, 200, answer);
  reportServerError(
    "route",
    new Error("answer outside the contract"),
    requestIdOf(response),
    contract.id,
  );
  sendProblem(response, 503, "unavailable");
}

// No default for a missing member: the contract check below refuses such an answer.
const settingAnswer = (read: { tools: readonly string[]; changedAt?: string | null }) => ({
  tools: [...read.tools],
  changedAt: read.changedAt,
});
const studentAnswer = (read: { tools: readonly string[] }) => ({ tools: [...read.tools] });

async function guarded(
  response: ServerResponse,
  id: string,
  run: () => Promise<void>,
): Promise<void> {
  try {
    await run();
  } catch (error) {
    reportServerError("route", error, requestIdOf(response), id);
    sendProblem(response, 503, "unavailable");
  }
}

/** A GET is same-origin or carries no Sec-Fetch-Site. */
function sameOrigin(request: IncomingMessage): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site === undefined || (site.length === 1 && site[0] === "same-origin");
}

/** A read: same-origin GET, a session, a well-formed assignment id, then the port. */
function readRoute(
  which: typeof READ,
  run: (response: ServerResponse, token: string, assignmentId: string) => Promise<void>,
): Route {
  return {
    contract: which.contract,
    async handle(request, response, params) {
      if (!sameOrigin(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const assignmentId = idOf(params?.assignmentId);
      if (assignmentId === null) return sendProblem(response, 404, "not_found");
      await guarded(response, which.contract.id, () => run(response, token, assignmentId));
    },
  };
}

export function createProfileToolsRoutes(port: ProfileToolsPort): Route[] {
  return [
    readRoute(READ, async (response, token, assignmentId) =>
      send(response, READ, await port.read(token, assignmentId), settingAnswer),
    ),
    {
      contract: SET.contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const types = request.headersDistinct["content-type"];
        if (
          types?.length !== 1 ||
          types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
        ) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(
          request,
          SET.contract.request.maxBodyBytes!,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        if (!Value.Check(SET.contract.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const assignmentId = idOf(params?.assignmentId);
        if (assignmentId === null) return sendProblem(response, 404, "not_found");
        const { tools } = json.value as { tools: string[] };
        await guarded(response, SET.contract.id, async () =>
          send(response, SET, await port.set(token, assignmentId, tools), settingAnswer),
        );
      },
    },
    readRoute(STUDENT, async (response, token, assignmentId) =>
      send(response, STUDENT, await port.readAsStudent(token, assignmentId), studentAnswer),
    ),
  ];
}

/** The three routes over main's application withActor. */
export function createProfileToolsRoutesFor(main: { withActor: WithActor }): Route[] {
  return createProfileToolsRoutes(createProfileToolsPort(main.withActor));
}
