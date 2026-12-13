import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createWorkConclusions,
  type TeacherWorkConclusion,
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

// SRV-PREDANO-4 (Ductus#2071): the mentor's closing review of a submitted work.
// GET and PUT /api/v1/teacher/works/{documentId}/conclusion (the caller's own
// draft and the latest publication), POST .../conclusion/publish, and the
// owner's GET /api/v1/works/{documentId}/conclusion (only after a publication;
// 404 before). The session decides who asks; the RPCs decide the relation to the
// work, so a student, another person, an unknown work and a malformed id all
// read the same 404. No grade is read or written.
const find = (id: string) => ROUTES.find((route) => route.id === id)!;
const GET = find("teacher.work-conclusion.get");
const PUT = find("teacher.work-conclusion.put");
const PUBLISH = find("teacher.work-conclusion-publish.post");
const STUDENT = find("student.work-conclusion.get");
const bodyOf = (route: typeof GET) => route.responses.find((r) => r.status === 200)!.body!;

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;
const BIDI = /[‪-‮⁦-⁩]/u;

/** The text rules of collaboration.is_consultation_text, so a refusal never reaches the database. */
function validText(text: string): boolean {
  return (
    text.trim() !== "" &&
    text === text.normalize("NFC") &&
    !/\p{Cc}/u.test(text.replace(/[\n\t]/gu, "")) &&
    !BIDI.test(text)
  );
}

function unavailable(response: ServerResponse, id: string, error: unknown) {
  reportServerError("route", error, requestIdOf(response), id);
  sendProblem(response, 503, "unavailable");
}

function scopeOf(
  request: IncomingMessage,
  response: ServerResponse,
  params: Record<string, string> | undefined,
  mutation: boolean,
): { token: string; documentId: string } | null {
  const answer = mutation ? refuse : sendProblem;
  const token = liveSessionTokenFromCookie(request.headers.cookie);
  if (token === undefined) {
    answer(response, 401, "unauthorized");
    return null;
  }
  const documentId = workIdFromPath(params?.documentId ?? "");
  if (documentId === null) {
    answer(response, 404, "not_found");
    return null;
  }
  return { token, documentId };
}

type Refused = {
  readonly status: "unauthenticated" | "not_found" | "conflict" | "invalid" | "unavailable";
};

function refusalOf(response: ServerResponse, id: string, result: Refused) {
  if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (result.status === "not_found") return sendProblem(response, 404, "not_found");
  if (result.status === "conflict") return sendProblem(response, 409, "conflict");
  if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
  return unavailable(response, id, new Error("work conclusion unavailable"));
}

/** A fresh object of only the contract's fields, checked against the 200 body. */
function sendView(
  response: ServerResponse,
  route: typeof GET,
  view: TeacherWorkConclusion,
): boolean {
  const body = {
    draft: view.draft === null ? null : { text: view.draft.text, updatedAt: view.draft.updatedAt },
    published:
      view.published === null
        ? null
        : { text: view.published.text, publishedAt: view.published.publishedAt },
  };
  if (!Value.Check(bodyOf(route), body)) {
    unavailable(response, route.id, new Error("invalid work conclusion"));
    return false;
  }
  sendJson(response, 200, body);
  return true;
}

export function createWorkConclusionRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  const conclusions = createWorkConclusions(withActor);
  return [
    {
      contract: GET,
      async handle(request, response, params) {
        const scope = scopeOf(request, response, params, false);
        if (scope === null) return;
        const result = await conclusions.forTeacher(scope.token, scope.documentId);
        if (result.status !== "ok") return refusalOf(response, GET.id, result);
        sendView(response, GET, result.view);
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
        const { text } = json.value as { text: string | null };
        if (text !== null && !validText(text)) return sendProblem(response, 422, "invalid_input");
        const result = await conclusions.saveDraft(token, documentId, text);
        if (result.status !== "ok") return refusalOf(response, PUT.id, result);
        if (sendView(response, PUT, result.view)) {
          void recordActivity(token, withActor).catch(() => undefined);
        }
      },
    },
    {
      contract: PUBLISH,
      async handle(request, response, params) {
        const scope = scopeOf(request, response, params, true);
        if (scope === null) return;
        // No body (as work.review.post): the layers bound and refuse what is sent.
        const result = await conclusions.publish(scope.token, scope.documentId);
        if (result.status !== "ok") return refusalOf(response, PUBLISH.id, result);
        if (sendView(response, PUBLISH, result.view)) {
          void recordActivity(scope.token, withActor).catch(() => undefined);
        }
      },
    },
    {
      contract: STUDENT,
      async handle(request, response, params) {
        const scope = scopeOf(request, response, params, false);
        if (scope === null) return;
        const result = await conclusions.forStudent(scope.token, scope.documentId);
        if (result.status !== "ok") return refusalOf(response, STUDENT.id, result);
        // Before the first publication the student reads the same 404 as everyone else.
        if (result.published === null) return sendProblem(response, 404, "not_found");
        const body = { text: result.published.text, publishedAt: result.published.publishedAt };
        if (!Value.Check(bodyOf(STUDENT), body)) {
          return unavailable(response, STUDENT.id, new Error("invalid work conclusion"));
        }
        sendJson(response, 200, body);
      },
    },
  ];
}
