import { Value } from "@sinclair/typebox/value";

import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createRevisionRestore,
  type RevisionRestore,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

import { restoreBodyOf } from "./body.ts";

export { createParagraphRestoreRoutesFor } from "./paragraphs.ts";

// The record of a restore over HTTP (INT-21 C):
//   POST /api/v1/works/{documentId}/restores  {fromRevision, revision?}
// The session decides who asks; app.record_revision_restore decides whether
// the caller owns the work and which later revision the restore lands on.
// Another's, an unknown and a malformed work read the same 404 (C-23). The
// optional target is checked against the source's committed hash by the database,
// and the answer must name precisely that target when supplied.
const found = ROUTES.find((route) => route.id === "work.restore.post");
const ANSWER = found?.responses.find((response) => response.status === 200)?.body;
if (found === undefined || ANSWER === undefined) throw new Error("no contract work.restore.post");
const ROUTE = found;
const SCHEMA = ANSWER;

export function createRevisionRestoreRoute(record: RevisionRestore): Route {
  return {
    contract: ROUTE,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (token === undefined) return refuse(response, 401, "unauthorized");
      const parsed = await restoreBodyOf<{ fromRevision: number; revision?: number }>(
        request,
        response,
        ROUTE.request,
      );
      if (!parsed.ok) return;
      const { fromRevision, revision } = parsed.value;
      if (revision !== undefined && revision <= fromRevision)
        return sendProblem(response, 422, "invalid_input");
      const id = workIdFromPath(params?.documentId ?? "");
      if (id === null || !isWorkId(id)) return sendProblem(response, 404, "not_found");
      const result =
        parsed.value.revision === undefined
          ? await record(token, id, parsed.value.fromRevision)
          : await record(token, id, parsed.value.fromRevision, parsed.value.revision);
      if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
      if (result.status === "not_found") return sendProblem(response, 404, "not_found");
      if (result.status === "invalid") return sendProblem(response, 422, "invalid_input");
      // Only the outcome and the revision it names leave, and that revision is
      // always later than the one restored from. An answer outside the
      // contract is 503 although the record may already be written; a retry
      // then reads already_recorded, so the client never confirms twice.
      const body =
        result.status !== "ok"
          ? undefined
          : "revision" in result
            ? { outcome: result.outcome, revision: result.revision }
            : { outcome: result.outcome };
      const later =
        result.status !== "ok" ||
        !("revision" in result) ||
        (result.revision > parsed.value.fromRevision &&
          (parsed.value.revision === undefined || result.revision === parsed.value.revision));
      if (body === undefined || !later || !Value.Check(SCHEMA, body)) {
        const reason = body === undefined ? result.status : "answer outside the contract";
        reportServerError("route", new Error(reason), requestIdOf(response), ROUTE.id);
        return sendProblem(response, 503, "unavailable");
      }
      sendJson(response, 200, body);
    },
  };
}

export function createRevisionRestoreRouteFor({ withActor }: { withActor: WithActor }): Route {
  return createRevisionRestoreRoute(createRevisionRestore(withActor));
}
