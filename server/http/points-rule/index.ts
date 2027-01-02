// OC-9 and OC-45: PUT and GET /api/v1/teacher/assignments/{assignmentId}/points-rule
// and GET /api/v1/student/assignments/{assignmentId}/points-rule (contracts
// teacher.assignment-points-rule.put, teacher.assignment-points-rule.get and
// student.assignment-points-rule.get): the teacher switches on the sum of the points
// and what a late submission loses, the students read the second before they submit.
// GET /api/v1/teacher/works/{documentId}/points (teacher.work-points.get) gives the
// sum and the account of lateness of one work. It is an account, never a grade: no
// route here writes one. The session decides who asks, the database whether the
// relation holds; anyone else, an unknown and a malformed id read the same 404 (C-23).
// Every answer is checked against its contract before it leaves.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createPointsRulePort,
  type PointsRulePort,
  type PointsRuleValue,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  NO_TEACHING_RECORD,
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  type Route,
  sendJson,
  sendProblem,
  type TeachingRecord,
} from "../index.ts";

const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((r) => r.status === 200)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}
type Contract = ReturnType<typeof contractOf>;
const SET = contractOf("teacher.assignment-points-rule.put");
const TEACHER_READ = contractOf("teacher.assignment-points-rule.get");
const STUDENT_READ = contractOf("student.assignment-points-rule.get");
const WORK = contractOf("teacher.work-points.get");

type Params = Readonly<Record<string, string>> | undefined;
const assignmentOf = (params: Params): string | null => {
  const segment = params?.assignmentId;
  return segment !== undefined && UUID.test(segment) ? segment.toLowerCase() : null;
};
const workOf = (params: Params): string | null => workIdFromPath(params?.documentId ?? "");

type Outcome =
  | { readonly status: "read"; readonly value: unknown }
  | { readonly status: "unauthorized" | "not_found" | "invalid_input" };

/** Asks the port and sends its outcome: 401, 404, 422, else the value checked; a throw is 503. */
async function answer(
  response: ServerResponse,
  { contract, body }: Contract,
  ask: () => Promise<Outcome>,
): Promise<void> {
  try {
    const result = await ask();
    if (result.status !== "read") {
      const { status } = result;
      const code = status === "unauthorized" ? 401 : status === "invalid_input" ? 422 : 404;
      return sendProblem(response, code, status);
    }
    if (Value.Check(body, result.value)) return sendJson(response, 200, result.value);
    throw new Error("answer outside the contract");
  } catch (error) {
    reportServerError("route", error, requestIdOf(response), contract.id);
    sendProblem(response, 503, "unavailable");
  }
}

/** A GET is same-origin or carries no Sec-Fetch-Site. */
function sameOrigin(request: IncomingMessage): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site === undefined || (site.length === 1 && site[0] === "same-origin");
}

export function createPointsRuleRoutes(
  port: PointsRulePort,
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  const read = (
    expected: Contract,
    idOf: (params: Params) => string | null,
    ask: (token: string, id: string) => Promise<Outcome>,
  ): Route => ({
    contract: expected.contract,
    async handle(request, response, params) {
      if (!sameOrigin(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const id = idOf(params);
      if (id === null) return sendProblem(response, 404, "not_found");
      await answer(response, expected, () => ask(token, id));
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
        const id = assignmentOf(params);
        if (id === null) return sendProblem(response, 404, "not_found");
        await answer(response, SET, async () => {
          const result = await port.set(token, id, json.value as PointsRuleValue);
          return result.status === "read" ? { status: "read", value: result.rule } : result;
        });
        if (response.statusCode === 200) {
          recordTeaching(token, response, "assignment_changed", "assignment", id);
        }
      },
    },
    read(TEACHER_READ, assignmentOf, async (token, id) => {
      const result = await port.readAsTeacher(token, id);
      return result.status === "read" ? { status: "read", value: result.rule } : result;
    }),
    read(STUDENT_READ, assignmentOf, async (token, id) => {
      const result = await port.read(token, id);
      return result.status === "read" ? { status: "read", value: result.rule } : result;
    }),
    read(WORK, workOf, async (token, id) => {
      const result = await port.work(token, id);
      return result.status === "read" ? { status: "read", value: result.work } : result;
    }),
  ];
}

/** The four routes over main's application withActor. */
export function createPointsRuleRoutesFor(
  main: { withActor: WithActor },
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  return createPointsRuleRoutes(createPointsRulePort(main.withActor), recordTeaching);
}
