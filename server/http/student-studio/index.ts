// STUDIO-UGR-S7 (docs/contracts/student-studio-v1.md): the student's private
// Studio notebook on her own work, after server/http/teacher-studio. The
// database decides on every request whether the session's person is the
// work's student; anyone else, an unknown and a malformed work get one 404.
import type { ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  isWorkId,
  studentStudioGet,
  studentStudioPut,
  workIdFromPath,
} from "../../contracts/index.ts";
import {
  createActorReader,
  createStudentStudio,
  isStudentStudioState,
  type StudentStudio,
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
const SNAPSHOT = studentStudioGet.responses.find((response) => response.status === 200)!.body!;
type Snapshot = { revision: number; state: string; scope: string };
type Refusal = Exclude<Awaited<ReturnType<StudentStudio["get"]>>, { status: "ok" }>;

function unavailable(response: ServerResponse, route: string) {
  reportServerError("route", new Error("Studio unavailable"), requestIdOf(response), route);
  sendProblem(response, 503, "unavailable");
}

function refused(response: ServerResponse, route: string, result: Refusal, write: boolean) {
  if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (result.status === "not_found") return sendProblem(response, 404, "not_found");
  if (write && result.status === "invalid") return sendProblem(response, 422, "invalid_input");
  if (write && result.status === "conflict") return sendProblem(response, 409, "conflict");
  return unavailable(response, route);
}

export function createStudentStudioRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  const studio = createStudentStudio(withActor);
  const actors = createActorReader(withActor);

  // The token is fixed for this request. A previous tab's scope must never
  // select the account for a write. Only the authenticated session can do so.
  async function handle(response: ServerResponse, token: string, path: string, change?: Snapshot) {
    const documentId = workIdFromPath(path);
    if (documentId === null || !isWorkId(documentId))
      return sendProblem(response, 404, "not_found");
    const route = change ? studentStudioPut.id : studentStudioGet.id;
    const actor = await actors.currentActor(token).catch(() => null);
    if (actor === null) return unavailable(response, route);
    if (!actor.userId || !actor.institutionId) return sendProblem(response, 401, "unauthorized");
    const scope = principalScope(actor.userId, actor.institutionId);
    if (change && change.scope !== scope) {
      // A changed account is a conflict only on the caller's own work; on any
      // other work the answer stays that of an unknown work.
      const own = await studio.get(token, documentId);
      if (own.status !== "ok") return refused(response, route, own, false);
      return sendProblem(response, 409, "conflict");
    }
    const result = change
      ? await studio.save(token, documentId, change.revision, change.state)
      : await studio.get(token, documentId);
    if (result.status !== "ok" && result.status !== "saved") {
      return refused(response, route, result, change !== undefined);
    }
    const body = { revision: result.revision, state: result.state, scope };
    if (!Value.Check(SNAPSHOT, body)) return unavailable(response, route);
    sendJson(response, 200, body);
    if (change) void recordActivity(token, withActor).catch(() => undefined);
  }

  return [
    {
      contract: studentStudioGet,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        await handle(response, token, params?.documentId ?? "");
      },
    },
    {
      contract: studentStudioPut,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const types = request.headersDistinct["content-type"];
        if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(
          request,
          studentStudioPut.request.maxBodyBytes!,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const json = parseJson(raw.bytes);
        if (!json.ok) return sendProblem(response, 400, "invalid_json");
        if (!Value.Check(studentStudioPut.request.body!, json.value)) {
          return sendProblem(response, 422, "invalid_input");
        }
        const change = json.value as Snapshot;
        // Also refuses a base64 data: URL (voice, image, PDF) anywhere in the state.
        if (!isStudentStudioState(change.state)) return sendProblem(response, 422, "invalid_input");
        await handle(response, token, params?.documentId ?? "", change);
      },
    },
  ];
}
