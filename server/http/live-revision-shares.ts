import { Value } from "@sinclair/typebox/value";
import { isWorkId, ROUTES, workIdFromPath } from "../contracts/index.ts";
import { withWork, type WithActor } from "../database/index.ts";
import { liveSessionTokenFromCookie } from "../session/index.ts";
import { reportServerError } from "./error-catalog.ts";
import { readBodyWithLimit } from "./mutation-request.ts";
import { sendProblem } from "./problem.ts";
import { requestIdOf } from "./request-id.ts";
import { parseJson } from "./request-json.ts";
import { type Route, sendJson } from "./router.ts";
import { refuse } from "./security-headers.ts";

const ids = [
  "student.work.revision-shares.get",
  "student.work.revision-shares.post",
  "student.work.revision-share.delete",
] as const;
const refusals = new Map<unknown, readonly [number, string]>([
  ["ZD401", [401, "unauthorized"]],
  ["ZD403", [404, "not_found"]],
  ["ZD404", [404, "not_found"]],
  ["ZD409", [409, "conflict"]],
  ["ZD422", [422, "invalid_input"]],
]);
type ShareRow = { shareId: string; teacherId: string; revision: string };
const shareOf = (row: ShareRow) => ({
  shareId: row.shareId,
  teacherId: row.teacherId,
  revision: Number(row.revision),
});
const READ_SHARES =
  'SELECT share_id AS "shareId", teacher_id AS "teacherId", revision::text FROM collaboration.work_revision_shares($1)';
const CREATE =
  'SELECT share_id AS "shareId", teacher_id AS "teacherId", revision::text FROM collaboration.share_work_revision($1,$2,$3::uuid,$4::uuid)';
const DELETE = "SELECT collaboration.revoke_work_revision_share($1,$2::uuid) AS outcome";

export function createRevisionShareRoutesFor(withActor: WithActor): Route[] {
  return ids.map((id) => {
    const contract = ROUTES.find((entry) => entry.id === id);
    if (contract === undefined) throw new Error(`no contract ${id}`);
    const success = contract.responses[0]!;
    return {
      contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (!isWorkId(documentId)) return sendProblem(response, 404, "not_found");
        try {
          if (contract.method === "DELETE") {
            const shareId = params?.shareId;
            if (!Value.Check(contract.request.params!, { documentId, shareId }))
              return sendProblem(response, 404, "not_found");
            await withWork(withActor, token, documentId, async (tx, work) => {
              const { rows } = await tx.query<{ outcome: string }>(DELETE, [work.id, shareId]);
              if (rows.length !== 1 || rows[0]?.outcome !== "revoked")
                throw new Error("malformed share revocation");
            });
            response.writeHead(204, { "cache-control": "no-store" });
            return void response.end();
          }
          if (contract.method === "GET") {
            const result = await withWork(withActor, token, documentId, async (tx, work) => {
              const { rows: teachers } = await tx.query<{
                teacherId: string;
                givenName: string;
                familyName: string;
              }>(
                'SELECT teacher_id AS "teacherId", given_name AS "givenName", family_name AS "familyName" FROM collaboration.work_revision_share_recipients($1)',
                [work.id],
              );
              const { rows } = await tx.query<ShareRow>(READ_SHARES, [work.id]);
              return {
                teachers: teachers.map((r) => ({
                  teacherId: r.teacherId,
                  name: `${r.givenName} ${r.familyName}`.trim(),
                })),
                shares: rows.map(shareOf),
              };
            });
            if (!Value.Check(success.body!, result)) throw new Error("malformed share list");
            return sendJson(response, 200, result);
          }
          const media = request.headersDistinct["content-type"];
          if (
            media?.length !== 1 ||
            media[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
          )
            return refuse(response, 415, "unsupported_media_type");
          const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, 5_000);
          if (!raw.ok) return refuse(response, raw.status, raw.reason);
          const input = parseJson(raw.bytes);
          if (!input.ok) return sendProblem(response, 400, "invalid_json");
          if (!Value.Check(contract.request.body!, input.value))
            return sendProblem(response, 422, "invalid_input");
          const { revision, teacherId, requestKey } = input.value as {
            revision: number;
            teacherId: string;
            requestKey: string;
          };
          const result = await withWork(withActor, token, documentId, async (tx, work) => {
            const { rows } = await tx.query<ShareRow>(CREATE, [
              work.id,
              revision,
              teacherId,
              requestKey,
            ]);
            if (rows.length !== 1) throw new Error("malformed revision share");
            const share = shareOf(rows[0]!);
            if (!Value.Check(success.body!, share)) throw new Error("malformed revision share");
            return share;
          });
          return sendJson(response, 201, result);
        } catch (error) {
          const code =
            error !== null && typeof error === "object" && "code" in error ? error.code : undefined;
          const answer = refusals.get(code);
          if (answer !== undefined) return sendProblem(response, ...answer);
          reportServerError("route", error, requestIdOf(response), id);
          return sendProblem(response, 503, "unavailable");
        }
      },
    };
  });
}
