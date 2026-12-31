// ED-NOV-16-SRV: PUT and GET
// /api/v1/teacher/assignments/{assignmentId}/source-rule and GET
// /api/v1/student/assignments/{assignmentId}/source-rule (contracts
// teacher.assignment-source-rule.put, teacher.assignment-source-rule.get and
// student.assignment-source-rule.get): the teacher of the assignment says which
// types of sources its instructions allow, with a note; a student of the
// assignment reads the same, only for a warning. The types are those of the
// document format; an unknown one is 422. The session decides who asks, the
// database whether the relation holds; anyone else, an unknown and a malformed
// assignment read the same 404 (C-23). Every answer is checked against its
// contract before it leaves.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ASSIGNMENT_SOURCE_TYPES, ROUTES } from "../../contracts/index.ts";
import {
  createSourceRulePort,
  type SourceRulePort,
  type SourceRuleResult,
  type SourceRuleValue,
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

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((r) => r.status === 200)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}
const SET = contractOf("teacher.assignment-source-rule.put");
const READ = contractOf("student.assignment-source-rule.get");
const TEACHER_READ = contractOf("teacher.assignment-source-rule.get");

const idOf = (segment: string | undefined) =>
  segment !== undefined && UUID.test(segment) ? segment.toLowerCase() : null;

/** Asks the port and answers 401, 404, 422, 503 or the checked rule. */
async function answer(
  response: ServerResponse,
  { contract, body }: typeof SET,
  ask: () => Promise<SourceRuleResult>,
): Promise<void> {
  try {
    const result = await ask();
    if (result.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
    if (result.status === "invalid_input") return sendProblem(response, 422, "invalid_input");
    if (result.status !== "read") return sendProblem(response, 404, "not_found");
    if (!Value.Check(body, result.rule)) throw new Error("answer outside the contract");
    sendJson(response, 200, result.rule);
  } catch (error) {
    reportServerError("route", error, requestIdOf(response), contract.id);
    sendProblem(response, 503, "unavailable");
  }
}

export function createSourceRuleRoutes(
  port: SourceRulePort,
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  const read = (
    expected: typeof SET,
    ask: (token: string, assignmentId: string) => Promise<SourceRuleResult>,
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
        const given = json.value as SourceRuleValue;
        // In the order of the format, so the same set in another order is the same rule.
        const allowedTypes = ASSIGNMENT_SOURCE_TYPES.filter((t) => given.allowedTypes.includes(t));
        if (allowedTypes.length !== given.allowedTypes.length) {
          return sendProblem(response, 422, "invalid_input");
        }
        const assignmentId = idOf(params?.assignmentId);
        if (assignmentId === null) return sendProblem(response, 404, "not_found");
        await answer(response, SET, () =>
          port.set(token, assignmentId, { allowedTypes, note: given.note }),
        );
        if (response.statusCode === 200) {
          recordTeaching(token, response, "assignment_changed", "assignment", assignmentId);
        }
      },
    },
    read(READ, (token, assignmentId) => port.read(token, assignmentId)),
    read(TEACHER_READ, (token, assignmentId) => port.readAsTeacher(token, assignmentId)),
  ];
}

/** The three routes over main's application withActor. */
export function createSourceRuleRoutesFor(
  main: { withActor: WithActor },
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  return createSourceRuleRoutes(createSourceRulePort(main.withActor), recordTeaching);
}
