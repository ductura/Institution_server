import { Value } from "@sinclair/typebox/value";

import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createFacultyThresholds,
  THRESHOLD_ORIGINS,
  THRESHOLD_ORIGINS_WITH_UNKNOWN,
  type CourseThresholdKind,
  type ThresholdOrigin,
  type ThresholdOriginWithUnknown,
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

// GET /api/v1/institution/origin-thresholds, PUT and DELETE
// /api/v1/institution/origin-thresholds/{origin} and GET
// /api/v1/works/{documentId}/origin-thresholds (SRV-1111, P-1 rule 12). The
// session decides who asks; the database decides who may: an account that is
// not a confirmed administrator of the institution is 403 on the first two,
// another's, an unknown or a malformed work is 404 on the comparison (C-23).
// A body the closed contract refuses, or one that names a kind twice, is 422.
// An answer outside the contract or a throw is 503 and reported, never a
// partial answer. The student and the teacher get the same bytes from the
// comparison: per kind one of the three words (in_line, for_review, exceeded)
// with the share measured and the threshold it follows from (NF-NAS-6-SRV).
//
// NF-ORIG-SEDMA-VRSTA (Ductus#2071): the same four routes in a second version
// that knows the seventh kind unknown_input (.../origin-thresholds-v2 and
// .../works/{documentId}/origin-thresholds/v2), with the same access, answers
// and errors; only the list of kinds differs. D-343, D-345: unknown_input
// and typed hold no threshold any more, but the lists here keep them: a kind outside is
// refused before the role is known, so a teacher would get 422 instead of 403,
// and removing a threshold from before would be 422 instead of 204.
//
// R-122: GET and PUT /api/v1/teacher/courses/{courseId}/origin-threshold-kinds, which
// kinds a course compares. Only a teacher of the course; everyone else, an unknown
// and a malformed course are 404. null (not narrowed) and [] (none) stay apart.
const COURSE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const BODY_TIMEOUT_MS = 5_000;

function contractOf(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  const body = contract?.responses.find((response) => response.status === 200)?.body;
  if (contract === undefined || body === undefined) throw new Error(`no contract ${id}`);
  return { contract, body };
}

function deleteContract(id: string) {
  const contract = ROUTES.find((route) => route.id === id);
  if (contract === undefined) throw new Error(`no contract ${id}`);
  return { contract };
}

/** The kind of origin of the path, or null when it is not on the closed list. */
function originOf<Origin extends string>(
  value: string | undefined,
  order: readonly Origin[],
): Origin | null {
  return order.find((origin) => origin === value) ?? null;
}

type Version = {
  readonly get: string;
  readonly put: string;
  readonly del: string;
  readonly compare: string;
  readonly origins: readonly ThresholdOriginWithUnknown[];
  readonly second: boolean;
};

const FIRST: Version = {
  get: "institution.origin-thresholds.get",
  put: "institution.origin-threshold.put",
  del: "institution.origin-threshold.delete",
  compare: "work.origin-thresholds.get",
  origins: THRESHOLD_ORIGINS satisfies readonly ThresholdOrigin[],
  second: false,
};
const SECOND: Version = {
  get: "institution.origin-thresholds-second.get",
  put: "institution.origin-threshold-second.put",
  del: "institution.origin-threshold-second.delete",
  compare: "work.origin-thresholds-second.get",
  origins: THRESHOLD_ORIGINS_WITH_UNKNOWN,
  second: true,
};

export type FacultyThresholdRoutesOptions = {
  readonly withActor: WithActor;
  /** Session activity for an accepted write (session/recordActivity). */
  readonly recordActivity?: (token: string) => Promise<unknown>;
};

export function createFacultyThresholdRoutes(options: FacultyThresholdRoutesOptions): Route[] {
  return [...routesOf(options, FIRST), ...routesOf(options, SECOND), ...courseRoutesOf(options)];
}

function unavailable(
  response: Parameters<typeof sendProblem>[0],
  id: string,
  error: unknown,
): void {
  reportServerError("route", error, requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

type Read = { readonly ok: true; readonly value: unknown } | { readonly ok: false };

/** The JSON of a write; otherwise the request is already refused. */
async function jsonOf(
  request: Parameters<Route["handle"]>[0],
  response: Parameters<Route["handle"]>[1],
  maxBodyBytes: number,
): Promise<Read> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    refuse(response, 415, "unsupported_media_type");
    return { ok: false };
  }
  const raw = await readBodyWithLimit(request, maxBodyBytes, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return { ok: false };
  }
  const json = parseJson(raw.bytes);
  if (json.ok) return { ok: true, value: json.value };
  sendProblem(response, 400, "invalid_json");
  return { ok: false };
}

function courseRoutesOf({
  withActor,
  recordActivity: touch,
}: FacultyThresholdRoutesOptions): Route[] {
  const thresholds = createFacultyThresholds(withActor);
  const get = contractOf("teacher.course-origin-threshold-kinds.get");
  const put = contractOf("teacher.course-origin-threshold-kinds.put");
  const input = put.contract.request.body;
  if (input === undefined) throw new Error(`no request body of ${put.contract.id}`);

  type Outcome = Awaited<ReturnType<typeof thresholds.readCourseKinds>>;
  /** Answers the outcome; true only when it was sent as a success. */
  function answer(
    response: Parameters<Route["handle"]>[1],
    { contract, body: schema }: typeof get,
    courseId: string,
    result: Outcome,
  ): boolean {
    if (result.status === "unauthenticated") sendProblem(response, 401, "unauthorized");
    else if (result.status === "forbidden") sendProblem(response, 404, "not_found");
    else if (result.status === "invalid" && contract.method === "PUT") {
      sendProblem(response, 422, "invalid_input");
    } else if (result.status !== "ok") {
      unavailable(response, contract.id, new Error(result.status));
    } else {
      const body = { courseId, kinds: result.kinds };
      if (Value.Check(schema, body)) {
        sendJson(response, 200, body);
        return true;
      }
      unavailable(response, contract.id, new Error("answer outside the contract"));
    }
    return false;
  }

  const read: Route = {
    contract: get.contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const courseId = params?.courseId ?? "";
      if (!COURSE_ID.test(courseId)) return sendProblem(response, 404, "not_found");
      answer(response, get, courseId, await thresholds.readCourseKinds(token, courseId));
    },
  };
  const replace: Route = {
    contract: put.contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const json = await jsonOf(request, response, put.contract.request.maxBodyBytes!);
      if (!json.ok) return;
      const courseId = params?.courseId ?? "";
      if (!COURSE_ID.test(courseId)) return sendProblem(response, 404, "not_found");
      if (!Value.Check(input, json.value)) return sendProblem(response, 422, "invalid_input");
      const { kinds } = json.value as { kinds: CourseThresholdKind[] | null };
      if (new Set(kinds).size !== (kinds?.length ?? 0)) {
        return sendProblem(response, 422, "invalid_input");
      }
      const result = await thresholds.putCourseKinds(token, courseId, kinds);
      if (answer(response, put, courseId, result) && touch !== undefined) {
        void touch(token).catch(() => undefined);
      }
    },
  };
  return [read, replace];
}

function routesOf(
  { withActor, recordActivity: touch }: FacultyThresholdRoutesOptions,
  version: Version,
): Route[] {
  const thresholds = createFacultyThresholds(withActor);
  const get = contractOf(version.get);
  const put = contractOf(version.put);
  const del = deleteContract(version.del);
  const compare = contractOf(version.compare);
  const input = put.contract.request.body;
  if (input === undefined) throw new Error(`no request body of ${version.put}`);

  const read: Route = {
    contract: get.contract,
    async handle(request, response) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const target = request.url ?? "";
      const queryAt = target.indexOf("?");
      if (queryAt >= 0 && new URLSearchParams(target.slice(queryAt + 1)).size > 0) {
        return sendProblem(response, 422, "invalid_input");
      }
      const result = version.second
        ? await thresholds.readSecond(token)
        : await thresholds.read(token);
      if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
      if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
      if (result.status !== "ok")
        return unavailable(response, get.contract.id, new Error(result.status));
      const body = { thresholds: result.thresholds };
      if (!Value.Check(get.body, body)) {
        return unavailable(response, get.contract.id, new Error("answer outside the contract"));
      }
      sendJson(response, 200, body);
    },
  };

  const replace: Route = {
    contract: put.contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const json = await jsonOf(request, response, put.contract.request.maxBodyBytes!);
      if (!json.ok) return;
      const origin = originOf(params?.origin, version.origins);
      if (origin === null || !Value.Check(input, json.value)) {
        return sendProblem(response, 422, "invalid_input");
      }
      const value = json.value as { thresholdPercent: number; strictness: "hard" | "soft" };
      const result = await thresholds.put(token, { origin, ...value });
      if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
      if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
      if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
      if (result.status !== "ok")
        return unavailable(response, put.contract.id, new Error(result.status));
      const body = { changed: result.changed };
      if (!Value.Check(put.body, body)) {
        return unavailable(response, put.contract.id, new Error("answer outside the contract"));
      }
      if (touch !== undefined) void touch(token).catch(() => undefined);
      sendJson(response, 200, body);
    },
  };

  const remove: Route = {
    contract: del.contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const origin = originOf(params?.origin, version.origins);
      if (origin === null) return sendProblem(response, 422, "invalid_input");
      const result = await thresholds.clear(token, origin);
      if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
      if (result.status === "forbidden") return sendProblem(response, 403, "forbidden");
      if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
      if (result.status !== "ok")
        return unavailable(response, del.contract.id, new Error(result.status));
      if (touch !== undefined) void touch(token).catch(() => undefined);
      response.writeHead(204, { "cache-control": "no-store" });
      response.end();
    },
  };

  const comparison: Route = {
    contract: compare.contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null) return sendProblem(response, 404, "not_found");
      const result = version.second
        ? await thresholds.compareSecond(token, documentId)
        : await thresholds.compare(token, documentId);
      if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
      if (result.status === "forbidden" || result.status === "invalid") {
        return sendProblem(response, 404, "not_found");
      }
      if (result.status !== "ok") {
        return unavailable(response, compare.contract.id, new Error(result.status));
      }
      const body = { comparison: result.comparison, rules: result.rules };
      if (!Value.Check(compare.body, body)) {
        return unavailable(response, compare.contract.id, new Error("answer outside the contract"));
      }
      sendJson(response, 200, body);
    },
  };

  return [read, replace, remove, comparison];
}

/** The routes over main's application withActor; server/server.ts mounts them. */
export function createFacultyThresholdRoutesFor(main: { withActor: WithActor }): Route[] {
  return createFacultyThresholdRoutes({
    withActor: main.withActor,
    recordActivity: (token) => recordActivity(token, main.withActor),
  });
}
