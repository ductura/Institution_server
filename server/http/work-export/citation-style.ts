// GET /api/v1/works/{documentId}/citation-style (work.citation-style.get, FAK-4-SRV): the citation
// style of a work from its faculty. The database decides access and answers one not_found for every
// refusal (C-23). It reads no text and writes no access log. A read that fails is 503 and reported,
// never a work without a style.
// PUT on the same path (work.citation-style.put): the student's own choice, where no confirmed
// source names a style. A body outside the contract is 422; a confirmed style and a submitted work
// are 409.
import { Value } from "@sinclair/typebox/value";

import {
  isWorkId,
  ROUTES,
  WorkCitationStyle,
  workCitationStylePut,
  WorkCitationStyleInput,
  workIdFromPath,
} from "../../contracts/index.ts";
import {
  createWorkCitationStyleWriter,
  createWorkFacultyStyleReader,
  type WithActor,
  type WorkCitationStyleWriter,
  type WorkFacultyStyleReader,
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
  type Databases,
  type Route,
} from "../index.ts";

const CONTRACT = (() => {
  const found = ROUTES.find((route) => route.id === "work.citation-style.get");
  if (found === undefined) throw new Error("no contract work.citation-style.get");
  return found;
})();

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;

export function createWorkCitationStyleRoute(read: WorkFacultyStyleReader): Route {
  return {
    contract: CONTRACT,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null || !isWorkId(documentId))
        return sendProblem(response, 404, "not_found");
      try {
        const style = await read(token, documentId);
        if (style === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (style === "not_found") return sendProblem(response, 404, "not_found");
        if (!Value.Check(WorkCitationStyle, style)) throw new Error("work citation style: answer");
        return sendJson(response, 200, style);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), CONTRACT.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

export function createWorkCitationStylePutRoute(
  write: WorkCitationStyleWriter,
  withActor: WithActor,
): Route {
  return {
    contract: workCitationStylePut,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const types = request.headersDistinct["content-type"];
      if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? ""))
        return refuse(response, 415, "unsupported_media_type");
      const limit = workCitationStylePut.request.maxBodyBytes ?? 0;
      const raw = await readBodyWithLimit(request, limit, BODY_TIMEOUT_MS);
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      const documentId = workIdFromPath(params?.documentId ?? "");
      if (documentId === null || !isWorkId(documentId))
        return sendProblem(response, 404, "not_found");
      if (!Value.Check(WorkCitationStyleInput, json.value))
        return sendProblem(response, 422, "invalid_input");
      try {
        const style = await write(token, documentId, json.value.style);
        if (style === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (style === "not_found") return sendProblem(response, 404, "not_found");
        if (style === "conflict") return sendProblem(response, 409, "conflict");
        if (!Value.Check(WorkCitationStyle, style)) throw new Error("work citation style: answer");
        sendJson(response, 200, style);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), workCitationStylePut.id);
        return sendProblem(response, 503, "unavailable");
      }
      void recordActivity(token, withActor).catch(() => undefined);
    },
  };
}

/** Both routes over main's application withActor. */
export function createWorkCitationStyleRoutesFor({
  withActor,
}: Pick<Databases["main"], "withActor">): Route[] {
  return [
    createWorkCitationStyleRoute(createWorkFacultyStyleReader(withActor)),
    createWorkCitationStylePutRoute(createWorkCitationStyleWriter(withActor), withActor),
  ];
}
