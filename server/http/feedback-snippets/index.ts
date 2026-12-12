// POST-SRV-PREDLOSCI-KOMENTARA: the HTTP edge of teacher.feedback-snippets.get, .post, .put and
// .delete, a teacher's feedback snippets. The caller comes from the session, the snippet from
// the path; who may is the database's. The list and an add without a confirmed teacher role
// are 403; a change or removal of a snippet that is not the caller's own (a shared one
// included), an unknown and a malformed id are the same 404 (C-23). A body outside the
// contract is 422 before the database, a course the caller does not teach 422 from it, the
// 201st snippet 409; a throw is 503 and is reported.
import type { IncomingMessage, ServerResponse } from "node:http";

import { Value } from "@sinclair/typebox/value";

import {
  teacherFeedbackSnippetsDelete,
  teacherFeedbackSnippetsGet,
  teacherFeedbackSnippetsPost,
  teacherFeedbackSnippetsPut,
  type FeedbackSnippetInput,
} from "../../contracts/index.ts";
import { createFeedbackSnippets, type WithActor } from "../../database/index.ts";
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

const JSON_MEDIA_TYPE = /^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu;
const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

type Refusal = "unauthorized" | "forbidden" | "not_found" | "limit_reached" | "invalid_input";

function sendRefusal(response: ServerResponse, code: Refusal): void {
  if (code === "unauthorized") return sendProblem(response, 401, code);
  if (code === "forbidden") return sendProblem(response, 403, code);
  if (code === "not_found") return sendProblem(response, 404, code);
  if (code === "limit_reached") return sendProblem(response, 409, "conflict");
  sendProblem(response, 422, code);
}

function unavailable(response: ServerResponse, route: string, error: unknown): void {
  reportServerError("route", error, requestIdOf(response), route);
  sendProblem(response, 503, "unavailable");
}

/** The snippet id of the path in its one spelling (lowercase), or undefined. */
function snippetIdOf(sent: string | undefined): string | undefined {
  const id = (sent ?? "").toLowerCase();
  return UUID.test(id) ? id : undefined;
}

type Body = { ok: true; input: FeedbackSnippetInput } | { ok: false };

/** The JSON body of an add or a change, checked against the contract; refused if not. */
async function inputOf(
  request: IncomingMessage,
  response: ServerResponse,
  contract: typeof teacherFeedbackSnippetsPost | typeof teacherFeedbackSnippetsPut,
): Promise<Body> {
  const types = request.headersDistinct["content-type"];
  if (types?.length !== 1 || !JSON_MEDIA_TYPE.test(types[0] ?? "")) {
    refuse(response, 415, "unsupported_media_type");
    return { ok: false };
  }
  const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes ?? 0, BODY_TIMEOUT_MS);
  if (!raw.ok) {
    refuse(response, raw.status, raw.reason);
    return { ok: false };
  }
  const json = parseJson(raw.bytes);
  if (!json.ok) {
    sendProblem(response, 400, "invalid_json");
    return { ok: false };
  }
  if (!Value.Check(contract.request.body!, json.value)) {
    sendRefusal(response, "invalid_input");
    return { ok: false };
  }
  return { ok: true, input: json.value as FeedbackSnippetInput };
}

export function createFeedbackSnippetRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  const snippets = createFeedbackSnippets(withActor);
  return [
    {
      contract: teacherFeedbackSnippetsGet,
      async handle(request, response) {
        const site = request.headersDistinct["sec-fetch-site"];
        if (site !== undefined && (site.length !== 1 || site[0] !== "same-origin")) {
          return sendProblem(response, 403, "forbidden");
        }
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendRefusal(response, "unauthorized");
        try {
          const result = await snippets.list(token);
          if (result.status !== "listed") return sendRefusal(response, result.status);
          sendJson(response, 200, { snippets: result.snippets });
        } catch (error) {
          unavailable(response, teacherFeedbackSnippetsGet.id, error);
        }
      },
    },
    {
      contract: teacherFeedbackSnippetsPost,
      async handle(request, response) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const body = await inputOf(request, response, teacherFeedbackSnippetsPost);
        if (!body.ok) return;
        try {
          const result = await snippets.create(token, body.input);
          if (result.status !== "created") return sendRefusal(response, result.status);
          sendJson(response, 201, result.snippet);
        } catch (error) {
          return unavailable(response, teacherFeedbackSnippetsPost.id, error);
        }
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
    {
      contract: teacherFeedbackSnippetsPut,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const body = await inputOf(request, response, teacherFeedbackSnippetsPut);
        if (!body.ok) return;
        const id = snippetIdOf(params?.snippetId);
        if (id === undefined) return sendRefusal(response, "not_found");
        try {
          const result = await snippets.update(token, id, body.input);
          if (result.status !== "updated") return sendRefusal(response, result.status);
          sendJson(response, 200, result.snippet);
        } catch (error) {
          return unavailable(response, teacherFeedbackSnippetsPut.id, error);
        }
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
    {
      contract: teacherFeedbackSnippetsDelete,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const id = snippetIdOf(params?.snippetId);
        if (id === undefined) return sendRefusal(response, "not_found");
        try {
          const result = await snippets.remove(token, id);
          if (result.status !== "deleted") return sendRefusal(response, result.status);
          response.writeHead(204, { "cache-control": "no-store" });
          response.end();
        } catch (error) {
          return unavailable(response, teacherFeedbackSnippetsDelete.id, error);
        }
        void recordActivity(token, withActor).catch(() => undefined);
      },
    },
  ];
}
