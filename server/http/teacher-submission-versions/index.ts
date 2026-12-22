import { Value } from "@sinclair/typebox/value";

import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createTeacherSubmissionVersion,
  createTeacherVersionReadingProgress,
  type ReadChapter,
  type WithActor,
} from "../../database/index.ts";
import { verifyWorkSnapshot, workKindFields } from "../../evidence/index.ts";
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

// SRV-PREDANO-7 (Ductus#2071 c.7667436658): one submitted version of a
// student's work for the teacher of the course, and the teacher's reading
// progress per version (the version-keyed twin of teacher.reading-progress.*).
//   GET /api/v1/teacher/works/{documentId}/submission-versions/{revision}
//   GET and PUT .../submission-versions/{revision}/reading-progress
// The edge only: a live session cookie (401), a path id decoded once (an id that
// is not one is the same 404 as another's work, C-23), a revision number (422),
// then the database decides the relation and whether the revision is a version
// (submitted and not withdrawn). The version is checked to be a canonical document
// of its kind (text, slides, spreadsheet) before it is released.
const TEXT = ROUTES.find((route) => route.id === "teacher.work.submission-version.get")!;
const GET = ROUTES.find((route) => route.id === "teacher.version-reading-progress.get")!;
const PUT = ROUTES.find((route) => route.id === "teacher.version-reading-progress.put")!;
const TEXT_BODY = TEXT.responses.find((response) => response.status === 200)!.body!;
const GET_BODY = GET.responses.find((response) => response.status === 200)!.body!;
const PUT_BODY = PUT.responses.find((response) => response.status === 200)!.body!;

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;

type Response = Parameters<typeof sendProblem>[0];

/** The revision of the path, or null for one that is not a positive safe integer. */
export function revisionOf(value: string): number | null {
  if (!/^[1-9][0-9]{0,15}(?![\s\S])/u.test(value)) return null;
  const revision = Number(value);
  return Number.isSafeInteger(revision) ? revision : null;
}

function unavailable(response: Response, id: string, error: unknown) {
  reportServerError("route", error, requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

const bodyOf = (chapters: readonly ReadChapter[]) => ({
  chapters: chapters.map(({ nodeId, readAt }) => ({ nodeId, readAt })),
});

export function createTeacherSubmissionVersionRoutesFor({
  withActor,
}: {
  withActor: WithActor;
}): Route[] {
  const versions = createTeacherSubmissionVersion(withActor);
  const progress = createTeacherVersionReadingProgress(withActor);
  return [
    {
      contract: TEXT,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null || !isWorkId(documentId)) {
          return sendProblem(response, 404, "not_found");
        }
        const revision = revisionOf(params?.revision ?? "");
        if (revision === null) return sendProblem(response, 422, "invalid_input");
        try {
          const result = await versions.get(token, documentId, revision);
          if (result.status === "unauthenticated") {
            return sendProblem(response, 401, "unauthorized");
          }
          if (result.status === "not_found") return sendProblem(response, 404, "not_found");
          if (result.status !== "ok") {
            return unavailable(response, TEXT.id, new Error("submission version unavailable"));
          }
          const checked = await verifyWorkSnapshot(Buffer.from(result.body, "utf8"));
          if (!checked.ok) {
            return unavailable(response, TEXT.id, new Error("submission version not canonical"));
          }
          const body = {
            revision: result.revision,
            round: result.round,
            current: result.current,
            document: checked.text,
            ...workKindFields(checked.kind),
          };
          if (!Value.Check(TEXT_BODY, body)) {
            return unavailable(response, TEXT.id, new Error("invalid submission version"));
          }
          return sendJson(response, 200, body);
        } catch (error) {
          return unavailable(response, TEXT.id, error);
        }
      },
    },
    {
      contract: GET,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const revision = revisionOf(params?.revision ?? "");
        if (revision === null) return sendProblem(response, 422, "invalid_input");
        const result = await progress.list(token, documentId, revision);
        if (result.status !== "ok") {
          if (result.status === "unauthenticated") {
            return sendProblem(response, 401, "unauthorized");
          }
          if (result.status === "not_found") return sendProblem(response, 404, "not_found");
          if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
          return unavailable(response, GET.id, new Error("version reading progress unavailable"));
        }
        const body = bodyOf(result.chapters);
        if (!Value.Check(GET_BODY, body)) {
          return unavailable(response, GET.id, new Error("invalid version reading progress"));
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
        const revision = revisionOf(params?.revision ?? "");
        if (revision === null) return sendProblem(response, 422, "invalid_input");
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
        const result = await progress.save(token, documentId, revision, nodeIds);
        if (result.status !== "saved") {
          if (result.status === "unauthenticated") {
            return sendProblem(response, 401, "unauthorized");
          }
          if (result.status === "not_found") return sendProblem(response, 404, "not_found");
          if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
          return unavailable(response, PUT.id, new Error("version reading progress unavailable"));
        }
        const body = bodyOf(result.chapters);
        if (!Value.Check(PUT_BODY, body)) {
          return unavailable(response, PUT.id, new Error("invalid version reading progress"));
        }
        sendJson(response, 200, body);
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
  ];
}
