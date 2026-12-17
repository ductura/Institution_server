import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  isWorkId,
  teacherStudioGet,
  teacherStudioPut,
  workIdFromPath,
} from "../../contracts/index.ts";
import {
  createTeacherAccessReader,
  createTeacherStudio,
  isTeacherStudioState,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie, principalScope, recordActivity } from "../../session/index.ts";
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

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;
const SNAPSHOT = teacherStudioGet.responses.find((response) => response.status === 200)!.body!;
type Snapshot = { revision: number; state: string; scope: string };

function unavailable(response: ServerResponse, route: string) {
  reportServerError("route", new Error("Studio unavailable"), requestIdOf(response), route);
  sendProblem(response, 503, "unavailable");
}

export function createTeacherStudioRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  const studio = createTeacherStudio(withActor);
  const access = createTeacherAccessReader(withActor);

  // The token is fixed for this request. A previous tab's scope must never
  // select the account for a write. Only the authenticated session can do so.
  async function handle(response: ServerResponse, token: string, path: string, change?: Snapshot) {
    const documentId = workIdFromPath(path);
    if (documentId === null || !isWorkId(documentId))
      return sendProblem(response, 404, "not_found");
    const route = change ? teacherStudioPut.id : teacherStudioGet.id;
    const actor = await access(token).catch(() => null);
    if (actor === null) return unavailable(response, route);
    if (!actor.ok) return sendProblem(response, 401, "unauthorized");
    if (actor.access !== "allowed") return sendProblem(response, 404, "not_found");
    const scope = principalScope(actor.userId, actor.institutionId);
    if (change && change.scope !== scope) return sendProblem(response, 409, "conflict");
    const result = change
      ? await studio.save(token, documentId, change.revision, change.state)
      : await studio.get(token, documentId);
    if (result.status !== "ok" && result.status !== "saved") {
      if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
      if (result.status === "not_found") return sendProblem(response, 404, "not_found");
      if (change && result.status === "invalid") return sendProblem(response, 422, "invalid_input");
      if (change && result.status === "conflict") return sendProblem(response, 409, "conflict");
      return unavailable(response, route);
    }
    const body = { revision: result.revision, state: result.state, scope };
    if (!Value.Check(SNAPSHOT, body)) return unavailable(response, route);
    sendJson(response, 200, body);
    if (change) void recordActivity(token, withActor).catch(() => undefined);
  }

  return [
    {
      contract: teacherStudioGet,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        await handle(response, token, params?.documentId ?? "");
      },
    },
    {
      contract: teacherStudioPut,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const types = request.headersDistinct["content-type"];
        if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(
          request,
          teacherStudioPut.request.maxBodyBytes!,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        if (!Value.Check(teacherStudioPut.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const change = json.value as Snapshot;
        if (!isTeacherStudioState(change.state)) return sendProblem(response, 422, "invalid_input");
        await handle(response, token, params?.documentId ?? "", change);
      },
    },
  ];
}
