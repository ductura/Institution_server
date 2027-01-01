// GET /api/v1/works/{documentId}/submitted-files/{fileHash} (R-94; contract
// work.submitted-file.get). The edge only: a live session cookie (401), a path
// id decoded once (an id that is not one is the same 404 as another's work,
// C-23), a SHA-256 (422), then the database decides whether the caller may read
// the work and whether the file shows its live submission. Only a caller who
// may read the work learns that the file is another one (reason other_file).
import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import { createWorkFiles, type WithActor } from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  reportServerError,
  requestIdOf,
  type Route,
  sendJson,
  sendProblem,
  sendProblemWith,
} from "../index.ts";

const CONTRACT = ROUTES.find((route) => route.id === "work.submitted-file.get")!;
const NOT_FOUND = CONTRACT.errors.find((e) => e.status === 404 && e.code === "not_found")!;
const SHA256 = /^[0-9a-f]{64}(?![\s\S])/u;

export function createWorkFileRoutesFor({ withActor }: { withActor: WithActor }): Route[] {
  const files = createWorkFiles(withActor);
  return [
    {
      contract: CONTRACT,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null || !isWorkId(documentId)) {
          return sendProblem(response, 404, "not_found");
        }
        const fileSha256 = params?.fileHash ?? "";
        if (!SHA256.test(fileSha256)) return sendProblem(response, 422, "invalid_input");
        const result = await files.find(token, documentId, fileSha256);
        if (result.status === "ok") {
          return sendJson(response, 200, { revision: result.revision });
        }
        if (result.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
        if (result.status === "not_found") {
          return result.reason === undefined
            ? sendProblem(response, 404, "not_found")
            : sendProblemWith(response, NOT_FOUND, { reason: result.reason });
        }
        reportServerError(
          "route",
          new Error("submitted file unavailable"),
          requestIdOf(response),
          CONTRACT.id,
        );
        return sendProblem(response, 503, "unavailable");
      },
    },
  ];
}
