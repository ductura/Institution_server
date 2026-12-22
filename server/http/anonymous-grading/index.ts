// ANON-OCJENJIVANJE-SRV: the HTTP edge of anonymous grading of one assignment. Who may is the
// database's (the course teacher sets and reveals, a seminar group teacher of the course reads);
// the caller comes from the session, the assignment from the path. A malformed, foreign or
// unknown id is the same 404 (C-23); a query on the read is 422; a change the state does not
// allow is 409; an answer outside the contract, or a throw, is 503 and the throw is reported.
import { Value } from "@sinclair/typebox/value";

import {
  teacherAnonymousGradingGet,
  teacherAnonymousGradingPut,
  teacherAnonymousGradingRevealPost,
} from "../../contracts/index.ts";
import {
  createAnonymousGrading,
  type AnonymousGradingStore,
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const BODY_TIMEOUT_MS = 5_000;

type Response = Parameters<Route["handle"]>[1];
type Failure = { readonly status: string };

export type AnonymousGradingRoutesOptions = {
  readonly store: AnonymousGradingStore;
  /** Session activity for an accepted write (session/recordActivity). */
  readonly recordActivity?: (token: string) => Promise<unknown>;
};

function unavailable(response: Response, id: string, error: unknown) {
  reportServerError("route", error, requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

/** Sends the refusal of a failed outcome; false when the outcome is ok. */
function refused(response: Response, id: string, result: Failure): boolean {
  switch (result.status) {
    case "ok":
      return false;
    case "unauthenticated":
      sendProblem(response, 401, "unauthorized");
      return true;
    case "not_found":
      sendProblem(response, 404, "not_found");
      return true;
    case "invalid":
      sendProblem(response, 422, "invalid_input");
      return true;
    case "conflict":
      sendProblem(response, 409, "conflict");
      return true;
    default:
      unavailable(response, id, new Error(result.status));
      return true;
  }
}

export function createAnonymousGradingRoutes({
  store,
  recordActivity: touch,
}: AnonymousGradingRoutesOptions): Route[] {
  const readBody = teacherAnonymousGradingGet.responses[0].body;
  const putBody = teacherAnonymousGradingPut.responses[0].body;
  const revealBody = teacherAnonymousGradingRevealPost.responses[0].body;
  const putInput = teacherAnonymousGradingPut.request.body;
  if (putInput === undefined) throw new Error("no request body of the anonymous grading setting");

  function answer(response: Response, id: string, schema: unknown, body: unknown, token?: string) {
    if (!Value.Check(schema as never, body)) {
      return unavailable(response, id, new Error("answer outside the contract"));
    }
    if (token !== undefined && touch !== undefined) void touch(token).catch(() => undefined);
    sendJson(response, 200, body);
  }

  const read: Route = {
    contract: teacherAnonymousGradingGet,
    async handle(request, response, params) {
      const id = teacherAnonymousGradingGet.id;
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const target = request.url ?? "";
      const queryAt = target.indexOf("?");
      if (queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0) {
        return sendProblem(response, 422, "invalid_input");
      }
      const assignmentId = params?.assignmentId ?? "";
      if (!UUID.test(assignmentId)) return sendProblem(response, 404, "not_found");
      try {
        const result = await store.read(token, assignmentId.toLowerCase());
        if (result.status !== "ok") return void refused(response, id, result);
        return answer(response, id, readBody, result.view);
      } catch (error) {
        return unavailable(response, id, error);
      }
    },
  };

  const replace: Route = {
    contract: teacherAnonymousGradingPut,
    async handle(request, response, params) {
      const id = teacherAnonymousGradingPut.id;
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
        teacherAnonymousGradingPut.request.maxBodyBytes!,
        BODY_TIMEOUT_MS,
      );
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(putInput, json.value)) return sendProblem(response, 422, "invalid_input");
      const assignmentId = params?.assignmentId ?? "";
      if (!UUID.test(assignmentId)) return sendProblem(response, 404, "not_found");
      const { enabled } = json.value as { enabled: boolean };
      try {
        const result = await store.put(token, assignmentId.toLowerCase(), enabled);
        if (result.status !== "ok") return void refused(response, id, result);
        return answer(response, id, putBody, { changed: result.changed }, token);
      } catch (error) {
        return unavailable(response, id, error);
      }
    },
  };

  const reveal: Route = {
    contract: teacherAnonymousGradingRevealPost,
    async handle(request, response, params) {
      const id = teacherAnonymousGradingRevealPost.id;
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const raw = await readBodyWithLimit(
        request,
        teacherAnonymousGradingRevealPost.request.maxBodyBytes!,
        BODY_TIMEOUT_MS,
      );
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const assignmentId = params?.assignmentId ?? "";
      if (!UUID.test(assignmentId)) return sendProblem(response, 404, "not_found");
      try {
        const result = await store.reveal(token, assignmentId.toLowerCase());
        if (result.status !== "ok") return void refused(response, id, result);
        return answer(response, id, revealBody, { changed: result.changed }, token);
      } catch (error) {
        return unavailable(response, id, error);
      }
    },
  };

  return [read, replace, reveal];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createAnonymousGradingRoutesFor(main: { withActor: WithActor }): Route[] {
  return createAnonymousGradingRoutes({
    store: createAnonymousGrading(main.withActor),
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
