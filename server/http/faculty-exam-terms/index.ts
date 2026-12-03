// GET, POST and DELETE /api/v1/institution/faculty-exam-terms
// (institution.faculty-exam-terms.*, SRV-ED-ROK-FAKULTETA). The caller comes
// only from the session; the database decides whether the caller is a
// confirmed administrator of the institution (403 otherwise). A body the
// closed contract refuses, a day that does not exist and any query on the list
// are 422; the same day and name with another source is 409; an unknown,
// another institution's, a withdrawn and a malformed term are the same 404. An
// answer outside the contract or a throw is 503 and reported, never a partial
// answer. The origin layer checks POST and DELETE before they get here.
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import {
  createFacultyExamTerms,
  isExamTermDay,
  type ExamTermInput,
  type ExamTermResult,
  type FacultyExamTerms,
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
const GET_ID = "institution.faculty-exam-terms.get";
const POST_ID = "institution.faculty-exam-terms.post";
const DELETE_ID = "institution.faculty-exam-terms.delete";

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  if (contract === undefined) throw new Error(`no contract ${id}`);
  return contract;
}

const PROBLEMS = new Map<
  Exclude<ExamTermResult<unknown>["status"], "ok">,
  readonly [number, string]
>([
  ["unauthenticated", [401, "unauthorized"]],
  ["forbidden", [403, "forbidden"]],
  ["not_found", [404, "not_found"]],
  ["conflict", [409, "conflict"]],
  ["invalid", [422, "invalid_input"]],
  ["unavailable", [503, "unavailable"]],
]);

export type FacultyExamTermRoutesOptions = {
  readonly store: Pick<FacultyExamTerms, "list" | "add" | "withdraw">;
  /** Session activity for an accepted write (session/recordActivity). */
  readonly recordActivity?: (token: string) => Promise<unknown>;
};

/** The three routes over one store. */
export function createFacultyExamTermRoutes({
  store,
  recordActivity: touch,
}: FacultyExamTermRoutesOptions): Route[] {
  const getContract = contractOf(GET_ID);
  const listBody = getContract.responses[0]?.body;
  const postContract = contractOf(POST_ID);
  const input = postContract.request.body;
  const addedBody = postContract.responses[0]?.body;
  const deleteContract = contractOf(DELETE_ID);
  if (listBody === undefined || input === undefined || addedBody === undefined) {
    throw new Error("incomplete contract of the faculty exam terms");
  }

  /** Sends the refusal of a result that is not ok; true when it did. */
  const refused = <T>(
    response: Parameters<Route["handle"]>[1],
    result: ExamTermResult<T>,
  ): result is Exclude<ExamTermResult<T>, { status: "ok" }> => {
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
        const answer = { terms: result.value };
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

  const add: Route = {
    contract: postContract,
    async handle(request, response) {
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
        postContract.request.maxBodyBytes!,
        BODY_TIMEOUT_MS,
      );
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      // The closed schema, then a day that exists (the pattern alone allows 2027-02-30).
      if (
        !Value.Check(input, json.value) ||
        !isExamTermDay((json.value as ExamTermInput).startsOn)
      ) {
        return sendProblem(response, 422, "invalid_input");
      }
      const { name, startsOn, sourceUrl } = json.value as ExamTermInput;
      try {
        const result = await store.add(token, { name, startsOn, sourceUrl });
        if (refused(response, result)) return;
        const answer = { termId: result.value };
        if (Value.Check(addedBody, answer)) {
          if (touch !== undefined) void touch(token).catch(() => undefined);
          return sendJson(response, 201, answer);
        }
        reportServerError(
          "route",
          new Error("answer outside the contract"),
          requestIdOf(response),
          POST_ID,
        );
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), POST_ID);
      }
      return sendProblem(response, 503, "unavailable");
    },
  };

  const withdraw: Route = {
    contract: deleteContract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      try {
        const result = await store.withdraw(token, params?.termId ?? "");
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

  return [list, add, withdraw];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createFacultyExamTermRoutesFor(main: { withActor: WithActor }): Route[] {
  return createFacultyExamTermRoutes({
    store: createFacultyExamTerms(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
