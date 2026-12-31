// 5-M21-SRV (MASTER-5): PUT and GET
// /api/v1/teacher/assignments/{assignmentId}/late-rule and GET
// /api/v1/student/assignments/{assignmentId}/late-rule (contracts
// teacher.assignment-late-rule.put, teacher.assignment-late-rule.get and
// student.assignment-late-rule.get): the teacher of the assignment sets whether
// a submission after the deadline is allowed and what follows from it, in words
// that are only shown (PG-10); a student of the assignment reads the same rule.
// GET /api/v1/teacher/assignments/{assignmentId}/students/{studentId}/late-submissions
// and GET /api/v1/student/assignments/{assignmentId}/late-submissions (contracts
// teacher.late-submissions.get and student.late-submissions.get) show how late a
// submission was and the rule that stood at its deadline; while the names are
// hidden the teacher gets neither. The session decides who asks, the database
// whether the relation holds; anyone else, an unknown and a malformed assignment
// read the same 404 (C-23). Every answer is checked against its contract before
// it leaves.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import {
  createLateRulePort,
  type LateRulePort,
  type LateRuleValue,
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
const SET = contractOf("teacher.assignment-late-rule.put");
const READ = contractOf("student.assignment-late-rule.get");
const TEACHER_READ = contractOf("teacher.assignment-late-rule.get");
const LATE = contractOf("student.late-submissions.get");
const TEACHER_LATE = contractOf("teacher.late-submissions.get");

const idOf = (segment: string | undefined) =>
  segment !== undefined && UUID.test(segment) ? segment.toLowerCase() : null;

type Outcome = { readonly status: "read" | "unauthorized" | "not_found" | "invalid_input" };
type ReadOf<Result extends Outcome> = Extract<Result, { readonly status: "read" }>;

/** The outcome of the port on the wire: 401, 404, 422, else the checked value. */
function send<Result extends Outcome>(
  response: ServerResponse,
  { contract, body }: typeof SET,
  result: Result,
  valueOf: (read: ReadOf<Result>) => unknown,
): void {
  if (result.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
  if (result.status === "invalid_input") return sendProblem(response, 422, "invalid_input");
  if (result.status !== "read") return sendProblem(response, 404, "not_found");
  const value = valueOf(result as ReadOf<Result>);
  if (Value.Check(body, value)) return sendJson(response, 200, value);
  reportServerError(
    "route",
    new Error("answer outside the contract"),
    requestIdOf(response),
    contract.id,
  );
  sendProblem(response, 503, "unavailable");
}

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

export function createLateRuleRoutes(
  port: LateRulePort,
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  const read = <Result extends Outcome>(
    expected: typeof SET,
    ask: (token: string, assignmentId: string, studentId: string) => Promise<Result>,
    valueOf: (read: ReadOf<Result>) => unknown,
  ): Route => ({
    contract: expected.contract,
    async handle(request, response, params) {
      if (!sameOrigin(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const assignmentId = idOf(params?.assignmentId);
      const ofStudent = expected.contract.path.includes("{studentId}");
      const studentId = ofStudent ? idOf(params?.studentId) : "";
      if (assignmentId === null || studentId === null) {
        return sendProblem(response, 404, "not_found");
      }
      await guarded(response, expected.contract.id, async () =>
        send(response, expected, await ask(token, assignmentId, studentId), valueOf),
      );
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
        await guarded(response, SET.contract.id, async () => {
          const result = await port.set(token, assignmentId, json.value as LateRuleValue);
          send(response, SET, result, (read) => read.rule);
          // As the late-submission route: a rule about the due date.
          if (result.status === "read" && response.statusCode === 200) {
            recordTeaching(token, response, "deadline_changed", "assignment", assignmentId);
          }
        });
      },
    },
    read(
      READ,
      (token, assignmentId) => port.read(token, assignmentId),
      (answer) => answer.rule,
    ),
    read(
      TEACHER_READ,
      (token, assignmentId) => port.readAsTeacher(token, assignmentId),
      (answer) => answer.rule,
    ),
    read(
      LATE,
      (token, assignmentId) => port.late(token, assignmentId),
      (answer) => ({ submissions: answer.submissions }),
    ),
    read(
      TEACHER_LATE,
      (token, assignmentId, studentId) => port.lateAsTeacher(token, assignmentId, studentId),
      ({ status: _status, ...answer }) => answer,
    ),
  ];
}

/** The five routes over main's application withActor. */
export function createLateRuleRoutesFor(
  main: { withActor: WithActor },
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route[] {
  return createLateRuleRoutes(createLateRulePort(main.withActor), recordTeaching);
}
