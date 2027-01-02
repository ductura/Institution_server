// OC-308: PUT and GET /api/v1/teacher/assignments/{assignmentId}/deadline-window
// and GET /api/v1/student/assignments/{assignmentId}/deadline-window (contracts
// teacher.assignment-deadline-window.put, teacher.assignment-deadline-window.get
// and student.assignment-deadline-window.get): the teacher of the assignment
// gives everyone the same window after the deadline, a student of the assignment
// reads it with their own deadline. The session decides who asks, the database
// whether the relation holds and the change is still allowed; anyone else, an
// unknown and a malformed assignment read the same 404 (C-23). Every answer is
// checked against its contract before it leaves.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import {
  createDeadlineWindowPort,
  type DeadlineWindowPort,
  type DeadlineWindowResult,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  NO_TEACHING_RECORD,
  type TeachingRecord,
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
const STATUS = new Map<string, number>([
  ["unauthorized", 401],
  ["not_found", 404],
  ["conflict", 409],
  ["invalid_input", 422],
]);

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((r) => r.status === 200)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}
const SET = contractOf("teacher.assignment-deadline-window.put");
const READ = contractOf("student.assignment-deadline-window.get");
const TEACHER_READ = contractOf("teacher.assignment-deadline-window.get");

const idOf = (segment: string | undefined) =>
  segment !== undefined && UUID.test(segment) ? segment.toLowerCase() : null;

/** Asks the port and sends its outcome; true when a window left as 200. */
async function answer(
  response: ServerResponse,
  { contract, body }: typeof SET,
  ask: () => Promise<DeadlineWindowResult>,
): Promise<boolean> {
  try {
    const result = await ask();
    if (result.status !== "read") {
      sendProblem(response, STATUS.get(result.status)!, result.status);
      return false;
    }
    if (!Value.Check(body, result.window)) throw new Error("answer outside the contract");
    sendJson(response, 200, result.window);
    return true;
  } catch (error) {
    reportServerError("route", error, requestIdOf(response), contract.id);
    sendProblem(response, 503, "unavailable");
    return false;
  }
}

export function createDeadlineWindowRoutes(
  port: DeadlineWindowPort,
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  const read = (
    expected: typeof SET,
    ask: (token: string, assignmentId: string) => Promise<DeadlineWindowResult>,
  ): Route => ({
    contract: expected.contract,
    async handle(request, response, params) {
      // A GET is same-origin or carries no Sec-Fetch-Site.
      const site = request.headersDistinct["sec-fetch-site"];
      if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
        return sendProblem(response, 403, "forbidden");
      }
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const assignmentId = idOf(params?.assignmentId);
      if (assignmentId === null) return sendProblem(response, 404, "not_found");
      await answer(response, expected, () => ask(token, assignmentId));
    },
  });
  return [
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
        const { windowHours } = json.value as { windowHours: number | null };
        if (await answer(response, SET, () => port.set(token, assignmentId, windowHours))) {
          recordTeaching(token, response, "deadline_changed", "assignment", assignmentId);
        }
      },
    },
    read(TEACHER_READ, (token, assignmentId) => port.readAsTeacher(token, assignmentId)),
    read(READ, (token, assignmentId) => port.read(token, assignmentId)),
  ];
}

/** The three routes over main's application withActor. */
export function createDeadlineWindowRoutesFor(
  main: { withActor: WithActor },
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  return createDeadlineWindowRoutes(createDeadlineWindowPort(main.withActor), recordTeaching);
}
