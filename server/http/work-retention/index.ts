import { Value } from "@sinclair/typebox/value";

import { ROUTES, workIdFromPath } from "../../contracts/index.ts";
import { createWorkRetention, type WithActor } from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

const CONTRACT = ROUTES.find((route) => route.id === "work.retention.get")!;
const BODY = CONTRACT.responses.find((response) => response.status === 200)!.body!;

export function createWorkRetentionRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  const port = createWorkRetention(withActor);
  return [
    {
      contract: CONTRACT,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null) return sendProblem(response, 404, "not_found");
        const result = await port.read(token, documentId);
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "not_found") return sendProblem(response, 404, "not_found");
        if (result.status !== "ok") {
          reportServerError(
            "route",
            new Error("work retention unavailable"),
            requestIdOf(response),
            CONTRACT.id,
          );
          return sendProblem(response, 503, "unavailable");
        }
        const body = { deletionByRule: false, retention: result.retention };
        if (!Value.Check(BODY, body)) {
          reportServerError(
            "route",
            new Error("answer outside the contract"),
            requestIdOf(response),
            CONTRACT.id,
          );
          return sendProblem(response, 503, "unavailable");
        }
        sendJson(response, 200, body);
      },
    },
  ];
}
