// GET /api/v1/institution/course-rollouts and PUT, DELETE
// /api/v1/institution/course-rollouts/{courseId}
// (institution.course-rollouts.get, institution.course-rollout.put and
// .delete, SRV-PIL-UVODJENJE-PO-KOLEGIJIMA). The caller comes only from the
// session; the database decides whether the caller is a confirmed administrator
// of the institution (403 otherwise). A body the closed contract refuses, a day
// that does not exist, an end before the start and any query on the list are
// 422; an unknown, another institution's and a malformed course, and an exam
// term that is not a standing one of the institution, are the same 404. An
// answer outside the contract or a throw is 503 and reported, never a partial
// answer. The origin layer checks PUT and DELETE before they get here.
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import {
  createCourseRollouts,
  isCourseRolloutInput,
  type CourseRolloutInput,
  type CourseRolloutResult,
  type CourseRollouts,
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
const GET_ID = "institution.course-rollouts.get";
const PUT_ID = "institution.course-rollout.put";
const DELETE_ID = "institution.course-rollout.delete";

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  if (contract === undefined) throw new Error(`no contract ${id}`);
  return contract;
}

const PROBLEMS = new Map<
  Exclude<CourseRolloutResult<unknown>["status"], "ok">,
  readonly [number, string]
>([
  ["unauthenticated", [401, "unauthorized"]],
  ["forbidden", [403, "forbidden"]],
  ["not_found", [404, "not_found"]],
  ["invalid", [422, "invalid_input"]],
  ["unavailable", [503, "unavailable"]],
]);

export type CourseRolloutRoutesOptions = {
  readonly store: Pick<CourseRollouts, "list" | "assign" | "clear">;
  /** Session activity for an accepted write (session/recordActivity). */
  readonly recordActivity?: (token: string) => Promise<unknown>;
};

/** The three routes over one store. */
export function createCourseRolloutRoutes({
  store,
  recordActivity: touch,
}: CourseRolloutRoutesOptions): Route[] {
  const getContract = contractOf(GET_ID);
  const listBody = getContract.responses[0]?.body;
  const putContract = contractOf(PUT_ID);
  const input = putContract.request.body;
  const deleteContract = contractOf(DELETE_ID);
  if (listBody === undefined || input === undefined) {
    throw new Error("incomplete contract of the course rollouts");
  }

  /** Sends the refusal of a result that is not ok; true when it did. */
  const refused = <T>(
    response: Parameters<Route["handle"]>[1],
    result: CourseRolloutResult<T>,
  ): result is Exclude<CourseRolloutResult<T>, { status: "ok" }> => {
    if (result.status === "ok") return false;
    const [status, code] = PROBLEMS.get(result.status) ?? [503, "unavailable"];
    sendProblem(response, status, code);
    return true;
  };

  const list: Route = {
    contract: getContract,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const target = request.url ?? "";
      const queryAt = target.indexOf("?");
      if (queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0) {
        return sendProblem(response, 422, "invalid_input");
      }
      try {
        const result = await store.list(token);
        if (refused(response, result)) return;
        const answer = { courses: result.value };
        if (Value.Check(listBody, answer)) return sendJson(response, 200, answer);
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          GET_ID,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), GET_ID);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };

  const put: Route = {
    contract: putContract,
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
        putContract.request.maxBodyBytes!,
        BODY_TIMEOUT_MS,
      );
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      // The closed schema, then days that exist (the pattern alone allows 2027-02-30).
      if (
        !Value.Check(input, json.value) ||
        !isCourseRolloutInput(json.value as CourseRolloutInput)
      ) {
        return sendProblem(response, 422, "invalid_input");
      }
      const parsed = json.value as CourseRolloutInput;
      try {
        const result = await store.assign(token, params?.courseId ?? "", parsed);
        if (refused(response, result)) return;
        if (touch !== undefined) void touch(token).catch(() => undefined);
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
        return;
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), PUT_ID);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };

  const clear: Route = {
    contract: deleteContract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      try {
        const result = await store.clear(token, params?.courseId ?? "");
        if (refused(response, result)) return;
        if (touch !== undefined) void touch(token).catch(() => undefined);
        response.writeHead(204, { "cache-control": "no-store" });
        response.end();
        return;
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), DELETE_ID);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };

  return [list, put, clear];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createCourseRolloutRoutesFor(main: { withActor: WithActor }): Route[] {
  return createCourseRolloutRoutes({
    store: createCourseRollouts(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
