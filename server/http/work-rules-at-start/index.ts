// The faculty rules and the evidence profile a work started under
// (docs/contracts/work-rules-at-start-v1.md, R-155):
//   GET /api/v1/works/{documentId}/rules-at-start
// The session decides who asks and the database who may; no access, an unknown
// and a malformed work are one 404 (C-23). An answer is checked against its
// contract before it leaves.
import { Value } from "@sinclair/typebox/value";

import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createWorkRulesAtStart,
  type ReadWorkRulesAtStart,
  type WithActor,
} from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

const contract = ROUTES.find((route) => route.id === "work.rules-at-start.get")!;
const ANSWER = contract.responses.find((response) => response.status === 200)!.body!;

export function createWorkRulesAtStartRoutes(read: ReadWorkRulesAtStart): Route[] {
  return [
    {
      contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null || !isWorkId(documentId)) {
          return sendProblem(response, 404, "not_found");
        }
        const { status, ...body } = await read(token, documentId);
        if (status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (status === "not_found") return sendProblem(response, 404, "not_found");
        if (status !== "ok" || !Value.Check(ANSWER, body)) {
          const reason = new Error(status === "ok" ? "answer outside the contract" : "unavailable");
          reportServerError("route", reason, requestIdOf(response), contract.id);
          return sendProblem(response, 503, "unavailable");
        }
        sendJson(response, 200, body);
      },
    },
  ];
}

export function createWorkRulesAtStartRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  return createWorkRulesAtStartRoutes(createWorkRulesAtStart(withActor));
}
