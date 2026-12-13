import { Value } from "@sinclair/typebox/value";

import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createTeacherReadingProgress,
  type ReadChapter,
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

// GET and PUT /api/v1/teacher/works/{documentId}/reading-progress
// (SRV-PREDANO-3): the chapters the teacher of a work marked as read, the
// teacher's own note. The session decides who asks; the RPCs decide the
// relation to the work. Nothing of the work is read: the student of the work,
// another teacher, an unknown work and a malformed id all read the same 404.
const GET = ROUTES.find((route) => route.id === "teacher.reading-progress.get")!;
const PUT = ROUTES.find((route) => route.id === "teacher.reading-progress.put")!;
const GET_BODY = GET.responses.find((response) => response.status === 200)!.body!;
const PUT_BODY = PUT.responses.find((response) => response.status === 200)!.body!;

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;

type Response = Parameters<typeof sendProblem>[0];

function unavailable(response: Response, id: string, error: unknown) {
  reportServerError("route", error, requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

const bodyOf = (chapters: readonly ReadChapter[]) => ({
  chapters: chapters.map(({ nodeId, readAt }) => ({ nodeId, readAt })),
});

export function createTeacherReadingProgressRoutesFor({
  withActor,
}: {
  withActor: WithActor;
}): Route[] {
  const progress = createTeacherReadingProgress(withActor);
  return [
    {
      contract: GET,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await progress.list(token, documentId);
        if (result.status !== "ok") {
          if (result.status === "unauthenticated") {
            return sendProblem(response, 401, "unauthorized");
          }
          if (result.status === "not_found") return sendProblem(response, 404, "not_found");
          return unavailable(response, GET.id, new Error("reading progress unavailable"));
        }
        const body = bodyOf(result.chapters);
        if (!Value.Check(GET_BODY, body)) {
          return unavailable(response, GET.id, new Error("invalid reading progress"));
        }
        sendJson(response, 200, body);
      },
    },
    {
      contract: PUT,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const types = request.headersDistinct["content-type"];
        if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(
          request,
          PUT.request.maxBodyBytes ?? 0,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        if (!Value.Check(PUT.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        // The server answers a node lowercase; a chapter sent twice, in any case, is 422.
        const nodeIds = (json.value as { chapters: string[] }).chapters.map((id) =>
          id.toLowerCase(),
        );
        if (new Set(nodeIds).size !== nodeIds.length) {
          return sendProblem(response, 422, "invalid_input");
        }
        const result = await progress.save(token, documentId, nodeIds);
        if (result.status !== "saved") {
          if (result.status === "unauthenticated") {
            return sendProblem(response, 401, "unauthorized");
          }
          if (result.status === "not_found") return sendProblem(response, 404, "not_found");
          if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
          return unavailable(response, PUT.id, new Error("reading progress unavailable"));
        }
        const body = bodyOf(result.chapters);
        if (!Value.Check(PUT_BODY, body)) {
          return unavailable(response, PUT.id, new Error("invalid reading progress"));
        }
        sendJson(response, 200, body);
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
  ];
}
