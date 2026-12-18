// PRILOG-CRTEZ-VERZIJE-SRV: the HTTP edge of the drawings of a work (contract
// server/contracts/routes/drawing-attachments.ts,
// docs/contracts/drawing-attachments-v1.md). Only the edge: the session, the
// path, the JSON body against the contract, then the service. A refusal of
// the database is one answer each: 404 for no relation or nothing there
// (C-23), 409 already_submitted while the work has a live submission, 409
// conflict for a version that is not the newest, 422 invalid_input. Every
// stored upload writes one attachment.drawing_uploaded record to the log,
// without waiting for it.
import { Value } from "@sinclair/typebox/value";

import {
  drawingDisplayGet,
  drawingFileGet,
  studentDrawingsGet,
  studentDrawingsPost,
  studentDrawingVersionsPost,
  teacherDrawingsGet,
  workIdFromPath,
} from "../../contracts/index.ts";
import type { LogWriter } from "../../log/index.ts";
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

import {
  createDrawingAttachmentService,
  type DrawingAttachmentService,
  type DrawingUploaded,
  type VersionUpload,
} from "./service.ts";

export { versionBody } from "./service.ts";

const BODY_TIMEOUT_MS = 30_000;
const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const VERSION = /^(?:[1-9][0-9]?|100)$/u;
const REFUSALS = new Map<string, number>([
  ["unauthorized", 401],
  ["not_found", 404],
  ["already_submitted", 409],
  ["conflict", 409],
  ["invalid_input", 422],
  ["body_too_large", 413],
]);

type Contract = Route["contract"];
type Outcome = { readonly status: string; readonly body?: unknown };
type Handle = Route["handle"];
type PathOf = (
  params: Readonly<Record<string, string>> | undefined,
) => Record<string, string> | null;

function answer(response: Parameters<Handle>[1], result: Outcome): void {
  if (result.status === "ok") return sendJson(response, 200, result.body);
  sendProblem(response, REFUSALS.get(result.status) ?? 500, result.status);
}

/** A write: a live session, the JSON body checked against the contract, then `run`. */
function writeRoute(
  contract: Contract,
  actors: Databases["main"]["actorReader"],
  pathOf: PathOf,
  run: (
    token: string,
    params: Record<string, string>,
    body: unknown,
    requestId: string,
  ) => Promise<Outcome>,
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
        answer(response, await run(session.token, path, json.value, requestIdOf(response)));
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
  pathOf: PathOf,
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

/** The named id parameters, decoded, and the version when named; null unless the contract accepts them. */
function pathOf(contract: Contract, names: string[], withVersion = false): PathOf {
  return (params) => {
    const path: Record<string, string> = {};
    for (const name of names) {
      const id = workIdFromPath(params?.[name] ?? "");
      if (id === null) return null;
      path[name] = id;
    }
    if (withVersion) {
      const version = params?.version ?? "";
      if (!VERSION.test(version)) return null;
      path.version = version;
    }
    return Value.Check(contract.request.params!, path) ? path : null;
  };
}

type UploadBody = VersionUpload & { readonly title?: string; readonly expectedVersion?: number };

function uploadOf(body: unknown): VersionUpload {
  const { fileName, contentBase64, displayContentBase64, summary } = body as UploadBody;
  return { fileName, contentBase64, displayContentBase64, summary };
}

export function createDrawingAttachmentRoutes(
  service: (requestId: string) => DrawingAttachmentService,
  actors: Databases["main"]["actorReader"],
): Route[] {
  const reader = service("");
  return [
    writeRoute(
      studentDrawingsPost,
      actors,
      pathOf(studentDrawingsPost, ["assignmentId"]),
      (token, params, body, requestId) =>
        service(requestId).add(
          token,
          params.assignmentId!,
          (body as UploadBody).title!,
          uploadOf(body),
        ),
    ),
    readRoute(studentDrawingsGet, pathOf(studentDrawingsGet, ["assignmentId"]), (token, params) =>
      reader.list(token, params.assignmentId!, null),
    ),
    writeRoute(
      studentDrawingVersionsPost,
      actors,
      pathOf(studentDrawingVersionsPost, ["drawingId"]),
      (token, params, body, requestId) =>
        service(requestId).addVersion(
          token,
          params.drawingId!,
          (body as UploadBody).expectedVersion!,
          uploadOf(body),
        ),
    ),
    readRoute(
      teacherDrawingsGet,
      pathOf(teacherDrawingsGet, ["assignmentId", "studentId"]),
      (token, params) => reader.list(token, params.assignmentId!, params.studentId!),
    ),
    readRoute(drawingFileGet, pathOf(drawingFileGet, ["drawingId"], true), (token, params) =>
      reader.file(token, params.drawingId!, Number(params.version)),
    ),
    readRoute(drawingDisplayGet, pathOf(drawingDisplayGet, ["drawingId"], true), (token, params) =>
      reader.display(token, params.drawingId!, Number(params.version)),
    ),
  ];
}

/** The catalog record of one stored upload. */
export function drawingUploadedRecord(
  requestId: string,
  uploaded: DrawingUploaded,
  time: Date = new Date(),
) {
  return {
    time: time.toISOString(),
    event: "attachment.drawing_uploaded",
    requestId,
    accountKind: "student",
    fields: { ...uploaded },
  };
}

/** Writes the record of one stored upload without waiting for it. */
function logUploaded(log: LogWriter | undefined, requestId: string, uploaded: DrawingUploaded) {
  if (log === undefined) return;
  const record = drawingUploadedRecord(requestId, uploaded);
  void Promise.resolve()
    .then(() => log(record))
    .catch(() => undefined);
}

export function createDrawingAttachmentRoutesFor(
  main: Pick<Databases["main"], "withActor" | "actorReader">,
  env: NodeJS.ProcessEnv,
  root: string,
  log?: LogWriter,
): Route[] {
  const storage = attachmentStorage(env, root);
  return createDrawingAttachmentRoutes(
    (requestId) =>
      createDrawingAttachmentService(main.withActor, storage, (uploaded) =>
        logUploaded(log, requestId, uploaded),
      ),
    main.actorReader,
  );
}
