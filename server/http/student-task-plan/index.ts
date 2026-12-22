// GET and PUT /api/v1/student/assignments/{assignmentId}/plan and GET .../plan/suggestion
// (student.assignment-plan.get, .put and student.assignment-plan-suggestion.get, SRV-STU-PLAN,
// stu-plan-srv): the student's own plan of steps and an automatic plan worked backwards from the
// deadline. The HTTP edge only, as writing-pace: Sec-Fetch-Site on a read, when sent, exactly one
// same-origin (403); the origin layer checks the PUT before it gets here; then a live session
// cookie (401). Who may is the database's: a teacher, another course, another institution, an
// unknown and a malformed id are the same 404. A body the schema or the database refuses is 422, a
// stale expectedStateVersion is 409 with nothing written, an answer outside the contract or a
// throw is 503 and reported.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  studentAssignmentPlanGet,
  studentAssignmentPlanPut,
  studentAssignmentPlanSuggestionGet,
} from "../../contracts/index.ts";
import {
  createStudentTaskPlanPort,
  type StudentTaskPlanPort,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie, recordActivity } from "../../session/index.ts";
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
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const GOAL = /^[1-9][0-9]{0,6}$/u;

/** The word goal of the query: null for none, undefined for anything but one wordGoal=1..1000000. */
export function wordGoalOf(request: Pick<IncomingMessage, "url">): number | null | undefined {
  const query = new URL(request.url ?? "/", "http://localhost").searchParams;
  const keys = [...query.keys()];
  if (keys.length === 0) return null;
  if (keys.length !== 1 || keys[0] !== "wordGoal") return undefined;
  const value = query.get("wordGoal") ?? "";
  if (!GOAL.test(value)) return undefined;
  const goal = Number(value);
  return goal <= 1_000_000 ? goal : undefined;
}

function sameOrigin(request: IncomingMessage): boolean {
  const site = request.headersDistinct["sec-fetch-site"];
  return site === undefined || (site.length === 1 && site[0] === "same-origin");
}

function fail(
  response: ServerResponse,
  id: string,
  status: "unauthenticated" | "not_found" | "unavailable" | "invalid" | "conflict" | "ok",
): void {
  if (status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (status === "not_found") return sendProblem(response, 404, "not_found");
  if (status === "invalid") return sendProblem(response, 422, "invalid_input");
  if (status === "conflict") return sendProblem(response, 409, "conflict");
  if (status === "ok") {
    reportServerError("route", new Error("answer outside the contract"), requestIdOf(response), id);
  }
  return sendProblem(response, 503, "unavailable");
}

export type StudentTaskPlanRoutesOptions = {
  readonly port: StudentTaskPlanPort;
  /** Session activity for an accepted write (session/recordActivity). */
  readonly recordActivity?: (token: string) => Promise<unknown>;
};

/** The three routes over one port. */
export function createStudentTaskPlanRoutes({
  port,
  recordActivity: touch,
}: StudentTaskPlanRoutesOptions): Route[] {
  const planBody = studentAssignmentPlanGet.responses[0].body;
  const putBody = studentAssignmentPlanPut.responses[0].body;
  const input = studentAssignmentPlanPut.request.body;
  const suggestionBody = studentAssignmentPlanSuggestionGet.responses[0].body;

  const read: Route = {
    contract: studentAssignmentPlanGet,
    async handle(request, response, params) {
      if (!sameOrigin(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const assignmentId = params?.assignmentId ?? "";
      if (!UUID.test(assignmentId)) return sendProblem(response, 404, "not_found");
      try {
        const answer = await port.read(token, assignmentId);
        if (answer.status === "ok" && Value.Check(planBody, answer.plan)) {
          return sendJson(response, 200, answer.plan);
        }
        return fail(response, studentAssignmentPlanGet.id, answer.status);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), studentAssignmentPlanGet.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };

  const write: Route = {
    contract: studentAssignmentPlanPut,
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
        studentAssignmentPlanPut.request.maxBodyBytes,
        BODY_TIMEOUT_MS,
      );
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const assignmentId = params?.assignmentId ?? "";
      if (!UUID.test(assignmentId)) return sendProblem(response, 404, "not_found");
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(input, json.value)) return sendProblem(response, 422, "invalid_input");
      const { expectedStateVersion, steps } = json.value as {
        expectedStateVersion: string;
        steps: Parameters<StudentTaskPlanPort["write"]>[3];
      };
      try {
        const answer = await port.write(token, assignmentId, expectedStateVersion, steps);
        if (answer.status === "ok" && Value.Check(putBody, answer.plan)) {
          if (touch !== undefined) void touch(token).catch(() => undefined);
          return sendJson(response, 200, answer.plan);
        }
        return fail(response, studentAssignmentPlanPut.id, answer.status);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), studentAssignmentPlanPut.id);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };

  const suggest: Route = {
    contract: studentAssignmentPlanSuggestionGet,
    async handle(request, response, params) {
      if (!sameOrigin(request)) return sendProblem(response, 403, "forbidden");
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const assignmentId = params?.assignmentId ?? "";
      if (!UUID.test(assignmentId)) return sendProblem(response, 404, "not_found");
      const goal = wordGoalOf(request);
      if (goal === undefined) return sendProblem(response, 422, "invalid_input");
      try {
        const answer = await port.suggest(token, assignmentId, goal);
        if (answer.status === "ok" && Value.Check(suggestionBody, answer.suggestion)) {
          return sendJson(response, 200, answer.suggestion);
        }
        return fail(response, studentAssignmentPlanSuggestionGet.id, answer.status);
      } catch (error) {
        reportServerError(
          "route",
          error,
          requestIdOf(response),
          studentAssignmentPlanSuggestionGet.id,
        );
      }
      return sendProblem(response, 503, "unavailable");
    },
  };

  return [read, write, suggest];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createStudentTaskPlanRoutesFor(main: { withActor: WithActor }): Route[] {
  return createStudentTaskPlanRoutes({
    port: createStudentTaskPlanPort(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
