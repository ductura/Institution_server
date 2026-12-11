// SRV-PRILOZI-ISTR (Ductus#2071): the HTTP edge of the research attachments of
// a work (contract server/contracts/routes/research-attachments.ts,
// docs/contracts/research-attachments-v1.md). Only the edge: the session, the
// path, the JSON body against the contract, then the service. A refusal of
// the database is one answer each: 404 for no relation or nothing there
// (C-23), 409 already_submitted while the work has a live submission, 409
// conflict for a description that is not the newest, 422 invalid_input.
import { Value } from "@sinclair/typebox/value";

import {
  researchAttachmentGet,
  studentResearchAttachmentPut,
  studentResearchAttachmentsGet,
  studentResearchAttachmentsPost,
  teacherResearchAttachmentsGet,
  workIdFromPath,
} from "../../contracts/index.ts";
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

import { createResearchAttachmentService, type ResearchAttachmentService } from "./service.ts";

export { attachmentBody, packageBody } from "./service.ts";

const BODY_TIMEOUT_MS = 15_000;
const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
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

function answer(response: Parameters<Handle>[1], result: Outcome): void {
  if (result.status === "ok") return sendJson(response, 200, result.body);
  sendProblem(response, REFUSALS.get(result.status) ?? 500, result.status);
}

/** A write: a live session, the JSON body checked against the contract, then `run`. */
function writeRoute(
  contract: Contract,
  actors: Databases["main"]["actorReader"],
  pathOf: (params: Readonly<Record<string, string>> | undefined) => Record<string, string> | null,
  run: (token: string, params: Record<string, string>, body: unknown) => Promise<Outcome>,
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
        answer(response, await run(session.token, path, json.value));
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

export function createResearchAttachmentRoutes(
  service: ResearchAttachmentService,
  actors: Databases["main"]["actorReader"],
): Route[] {
  return [
    writeRoute(
      studentResearchAttachmentsPost,
      actors,
      ids(studentResearchAttachmentsPost, "assignmentId"),
      (token, params, body) => {
        const { kind, fileName, contentBase64, ...description } = body as {
          kind: string;
          fileName: string;
          contentBase64: string;
        } & Record<string, unknown>;
        return service.upload(token, params.assignmentId!, {
          kind,
          fileName,
          contentBase64,
          description,
        });
      },
    ),
    readRoute(
      studentResearchAttachmentsGet,
      ids(studentResearchAttachmentsGet, "assignmentId"),
      (token, params) => service.list(token, params.assignmentId!, null),
    ),
    writeRoute(
      studentResearchAttachmentPut,
      actors,
      ids(studentResearchAttachmentPut, "attachmentId"),
      (token, params, body) => {
        const { expectedVersion, ...description } = body as { expectedVersion: number } & Record<
          string,
          unknown
        >;
        return service.describe(token, params.attachmentId!, expectedVersion, description);
      },
    ),
    readRoute(researchAttachmentGet, ids(researchAttachmentGet, "attachmentId"), (token, params) =>
      service.read(token, params.attachmentId!),
    ),
    readRoute(
      teacherResearchAttachmentsGet,
      ids(teacherResearchAttachmentsGet, "assignmentId", "studentId"),
      (token, params) => service.list(token, params.assignmentId!, params.studentId!),
    ),
  ];
}

export function createResearchAttachmentRoutesFor(
  main: Pick<Databases["main"], "withActor" | "actorReader">,
  env: NodeJS.ProcessEnv,
  root: string,
): Route[] {
  return createResearchAttachmentRoutes(
    createResearchAttachmentService(main.withActor, attachmentStorage(env, root)),
    main.actorReader,
  );
}
