// The paragraphs of a work put back from an earlier revision (R-205):
//   POST and GET /api/v1/works/{documentId}/paragraph-restores
// The session decides who asks; the database whether the caller may and whether
// the stored texts prove the restore. No access, an unknown and a malformed
// work are one 404 (C-23). An answer is checked against its contract before it
// leaves.
import { Value } from "@sinclair/typebox/value";
import type { ServerResponse } from "node:http";

import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createParagraphRestores,
  type ParagraphRestore,
  type ParagraphRestores,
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

const POST = ROUTES.find((route) => route.id === "work.paragraph-restores.post")!;
const GET = ROUTES.find((route) => route.id === "work.paragraph-restores.get")!;

/** The one answer of a port, or its refusal. */
function answer(
  response: ServerResponse,
  contract: typeof POST,
  result: { readonly status: string },
): void {
  const { status, ...body } = result;
  if (status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
  if (status === "not_found") return sendProblem(response, 404, "not_found");
  if (status === "invalid") return sendProblem(response, 422, "invalid_input");
  const schema = contract.responses.find((known) => known.status === 200)!.body!;
  if (status !== "ok" || !Value.Check(schema, body)) {
    const reason = new Error(status === "ok" ? "answer outside the contract" : "unavailable");
    reportServerError("route", reason, requestIdOf(response), contract.id);
    return sendProblem(response, 503, "unavailable");
  }
  sendJson(response, 200, body);
}

export function createParagraphRestoreRoutes(port: ParagraphRestores): Route[] {
  return [
    {
      contract: POST,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const parsed = await restoreBodyOf<ParagraphRestore>(request, response, POST.request);
        if (!parsed.ok) return;
        if (parsed.value.revision <= parsed.value.fromRevision)
          return sendProblem(response, 422, "invalid_input");
        const id = workIdFromPath(params?.documentId ?? "");
        if (id === null || !isWorkId(id)) return sendProblem(response, 404, "not_found");
        answer(response, POST, await port.record(token, id, parsed.value));
      },
    },
    {
      contract: GET,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const id = workIdFromPath(params?.documentId ?? "");
        if (id === null || !isWorkId(id)) return sendProblem(response, 404, "not_found");
        answer(response, GET, await port.read(token, id));
      },
    },
  ];
}

export function createParagraphRestoreRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  return createParagraphRestoreRoutes(createParagraphRestores(withActor));
}
