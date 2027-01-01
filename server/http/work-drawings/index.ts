// PRILOG-CRTEZ-VERZIJE-SRV (Ductus#2074): the HTTP edge of the drawings of a
// work (contract server/contracts/routes/work-drawings.ts,
// docs/contracts/work-drawings-v1.md). Only the edge: the session, the path,
// the JSON body against the contract, then the service. A refusal of the
// database is one answer each: 404 for no relation or nothing there (C-23),
// 409 already_submitted while the work has a live submission, 409 conflict for
// a version that is not the newest, 422 invalid_input.
import { Value } from "@sinclair/typebox/value";

import {
  replayDrawingVersionsGet,
  studentWorkDrawingsGet,
  studentWorkDrawingsPost,
  studentWorkDrawingVersionsPost,
  teacherWorkDrawingsGet,
  workDrawingFileGet,
  workDrawingPreviewGet,
  workIdFromPath,
} from "../../contracts/index.ts";
import { readReplayDrawingVersions, type WithActor } from "../../database/index.ts";
import { checkSession, liveSessionTokenFromCookie } from "../../session/index.ts";
import { attachmentStorage } from "../attachments/index.ts";
import {
  type Databases,
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  type Route,
  sendJson,
  sendProblem,
} from "../index.ts";

import { createWorkDrawingService, type UploadInput, type WorkDrawingService } from "./service.ts";

const BODY_TIMEOUT_MS = 60_000;
const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const REFUSALS = new Map<string, number>([
  ["unauthorized", 401],
  ["not_found", 404],
  ["already_submitted", 409],
  ["conflict", 409],
  ["invalid_input", 422],
]);

type Contract = Route["contract"];
type Outcome = { readonly status: string; readonly body?: unknown };
type Handle = Route["handle"];
type Body = UploadInput & Record<string, unknown>;

function answer(response: Parameters<Handle>[1], result: Outcome): void {
  if (result.status === "ok") return sendJson(response, 200, result.body);
  sendProblem(response, REFUSALS.get(result.status) ?? 500, result.status);
}

/** A write: a live session, the JSON body checked against the contract, then `run`. */
function writeRoute(
  contract: Contract,
  actors: Databases["main"]["actorReader"],
  pathOf: (params: Readonly<Record<string, string>> | undefined) => Record<string, string> | null,
  run: (token: string, params: Record<string, string>, body: Body) => Promise<Outcome>,
): Route {
  return {
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      const session = await checkSession(token, actors, { live: true });
      if (!session.ok) {
        return session.refusal === "unauthenticated"
          ? refuse(response, 401, "unauthorized")
          : refuse(response, 503, "unavailable");
      }
      const path = pathOf(params);
      if (path === null) return refuse(response, 404, "not_found");
      const types = request.headersDistinct["content-type"];
      if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, BODY_TIMEOUT_MS);
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(contract.request.body!, json.value))
        return sendProblem(response, 422, "invalid_input");
      try {
        answer(response, await run(session.token, path, json.value as Body));
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** A read: a session cookie (the database checks it), the path, then `run`. */
function readRoute(
  contract: Contract,
  pathOf: (params: Readonly<Record<string, string>> | undefined) => Record<string, string> | null,
  run: (token: string, params: Record<string, string>) => Promise<Outcome>,
): Route {
  return {
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return sendProblem(response, 401, "unauthorized");
      const path = pathOf(params);
      if (path === null) return sendProblem(response, 404, "not_found");
      try {
        answer(response, await run(token, path));
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The named path parameters, decoded, when each is an id the contract accepts; else null. */
function ids(contract: Contract, ...names: string[]) {
  return (params: Readonly<Record<string, string>> | undefined): Record<string, string> | null => {
    const path: Record<string, string> = {};
    for (const name of names) {
      const id = workIdFromPath(params?.[name] ?? "");
      if (id === null) return null;
      path[name] = id;
    }
    return Value.Check(contract.request.params!, path) ? path : null;
  };
}

/** Text is trimmed; an empty optional summary is none. */
const trimmed = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const uploadOf = (body: Body): UploadInput => ({
  summary: trimmed(body.summary),
  fileName: body.fileName,
  contentBase64: body.contentBase64,
  previewBase64: body.previewBase64,
});

export function createWorkDrawingRoutes(
  service: WorkDrawingService,
  actors: Databases["main"]["actorReader"],
): Route[] {
  return [
    writeRoute(
      studentWorkDrawingsPost,
      actors,
      ids(studentWorkDrawingsPost, "assignmentId"),
      (token, params, body) =>
        service.create(token, params.assignmentId!, String(body.title).trim(), uploadOf(body)),
    ),
    writeRoute(
      studentWorkDrawingVersionsPost,
      actors,
      ids(studentWorkDrawingVersionsPost, "drawingId"),
      (token, params, body) =>
        service.addVersion(token, params.drawingId!, Number(body.expectedVersion), uploadOf(body)),
    ),
    readRoute(
      studentWorkDrawingsGet,
      ids(studentWorkDrawingsGet, "assignmentId"),
      (token, params) => service.list(token, params.assignmentId!, null),
    ),
    readRoute(
      teacherWorkDrawingsGet,
      ids(teacherWorkDrawingsGet, "assignmentId", "studentId"),
      (token, params) => service.list(token, params.assignmentId!, params.studentId!),
    ),
    readRoute(workDrawingPreviewGet, ids(workDrawingPreviewGet, "versionId"), (token, params) =>
      service.preview(token, params.versionId!),
    ),
    readRoute(workDrawingFileGet, ids(workDrawingFileGet, "versionId"), (token, params) =>
      service.file(token, params.versionId!),
    ),
  ];
}

/**
 * R-11: the versions with their places in the record the replay shows. An
 * answer outside the contract is 503, never a shorter list.
 */
export function replayDrawingVersionsRoute(withActor: WithActor): Route {
  const contract = replayDrawingVersionsGet;
  return readRoute(contract, ids(contract, "documentId"), async (token, { documentId }) => {
    const read = await readReplayDrawingVersions(withActor, token, documentId!);
    if (read.status === "unauthenticated") return { status: "unauthorized" };
    if (read.status === "not_found") return { status: "not_found" };
    if (read.status !== "ok") throw new Error("replay drawing versions: unavailable");
    const body = { drawingVersions: read.drawingVersions };
    if (!Value.Check(contract.responses[0]!.body!, body)) {
      throw new Error("replay drawing versions: an answer outside the contract");
    }
    return { status: "ok", body };
  });
}

export function createWorkDrawingRoutesFor(
  main: Pick<Databases["main"], "withActor" | "actorReader">,
  env: NodeJS.ProcessEnv,
  root: string,
): Route[] {
  return [
    ...createWorkDrawingRoutes(
      createWorkDrawingService(main.withActor, attachmentStorage(env, root)),
      main.actorReader,
    ),
    replayDrawingVersionsRoute(main.withActor),
  ];
}
