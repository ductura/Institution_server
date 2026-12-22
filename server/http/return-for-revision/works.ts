// NF-N-SKUPNO-SRV (Ductus#2064): POST /api/v1/teacher/assignments/{assignmentId}/returns-for-revision
// (teacher.returns-for-revision.post) and .../comments-publish (teacher.comments-publish.post): the
// teacher returns several works of the assignment for revision, or publishes the own drafts on
// them. The edge is bulk.ts; the rules are the ports' (server/database/return-for-revision/bulk.ts,
// server/database/comment-delay/on-works.ts). A port's refusal of the whole request is 404, its
// invalid 422 and its conflict 409; nothing of the request is written then.
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import type { CommentsPublishOnWorks, ReturnsForRevision } from "../../database/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";
import {
  NO_TEACHING_RECORD,
  parseJson,
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
  type TeachingRecord,
} from "../index.ts";

import { bulkRoute, type AccountOf, type BulkAnswer } from "./bulk.ts";

type ReturnsSent = {
  requestKey: string;
  documentIds: string[];
  expectedSubmissionIds?: (string | null)[];
  comment: string;
  revisionDueAt?: string;
};
type PublishSent = {
  requestKey: string;
  documentIds: string[];
  expectedSubmissionIds?: (string | null)[];
};

/** A refusal of the whole request by the port, as its problem. */
function refused(
  status: "unauthorized" | "not_found" | "invalid" | "conflict",
): Exclude<BulkAnswer, { status: 200 }> {
  switch (status) {
    case "unauthorized":
      return { status: 401, code: "unauthorized" };
    case "not_found":
      return { status: 404, code: "not_found" };
    case "invalid":
      return { status: 422, code: "invalid_input" };
    case "conflict":
      return { status: 409, code: "conflict" };
  }
}

/** A read without the action replay cache. Reopening the dialog must see a new submission. */
export function createSubmissionIdsRoute(port: Pick<ReturnsForRevision, "readSubmissions">): Route {
  const contract = ROUTES.find((route) => route.id === "teacher.assignment-submission-ids.post");
  const input = contract?.request.body;
  const output = contract?.responses.find((r) => r.status === 200)?.body;
  if (!contract || !input || !output) throw new Error("Missing submission selection contract");
  return {
    contract,
    async handle(request, response, params) {
      const token = liveSessionTokenFromCookie(request.headers.cookie);
      if (!token) return refuse(response, 401, "unauthorized");
      const types = request.headersDistinct["content-type"];
      if (
        types?.length !== 1 ||
        types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
      ) {
        return refuse(response, 415, "unsupported_media_type");
      }
      const raw = await readBodyWithLimit(request, contract.request.maxBodyBytes!, 5000);
      if (!raw.ok) return refuse(response, raw.status, raw.reason);
      const json = parseJson(raw.bytes);
      if (!json.ok) return sendProblem(response, 400, "invalid_json");
      if (!Value.Check(input, json.value)) return sendProblem(response, 422, "invalid_input");
      const { documentIds } = json.value as { documentIds: string[] };
      if (new Set(documentIds).size !== documentIds.length)
        return sendProblem(response, 422, "invalid_input");
      if (!Value.Check(contract.request.params!, params))
        return sendProblem(response, 404, "not_found");
      try {
        const result = await port.readSubmissions(
          token,
          params!.assignmentId!.toLowerCase(),
          documentIds,
        );
        if (result.status !== "ready") {
          const error = refused(result.status);
          return sendProblem(response, error.status, error.code);
        }
        const body = { items: result.items };
        if (!Value.Check(output, body)) throw new Error("Invalid submission selection");
        return sendJson(response, 200, body);
      } catch (error) {
        reportServerError("route", error, requestIdOf(response), contract.id);
        return sendProblem(response, 503, "unavailable");
      }
    },
  };
}

/** The works of a bulk answer that were returned now (outcome returned), each once. */
export function returnedWorksOf(body: unknown): string[] {
  const items = (body as { items?: unknown } | null)?.items;
  if (!Array.isArray(items)) return [];
  const ids = items.flatMap((item: unknown) => {
    const { documentId, outcome } = (item ?? {}) as { documentId?: unknown; outcome?: unknown };
    return outcome === "returned" && typeof documentId === "string" ? [documentId] : [];
  });
  return [...new Set(ids)];
}

export function createReturnsForRevisionRoute(
  port: Pick<ReturnsForRevision, "returnWorks">,
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
  accountOf?: AccountOf,
): Route {
  return bulkRoute<ReturnsSent>({
    accountOf,
    contractId: "teacher.returns-for-revision.post",
    idsOf: (sent) => sent.documentIds,
    canonical: (sent) => [
      sent.documentIds,
      sent.comment,
      sent.revisionDueAt ?? null,
      sent.expectedSubmissionIds ?? null,
    ],
    async run(token, assignmentId, sent) {
      if (
        sent.expectedSubmissionIds !== undefined &&
        sent.expectedSubmissionIds.length !== sent.documentIds.length
      ) {
        return refused("invalid");
      }
      const result = await port.returnWorks(
        token,
        assignmentId,
        sent.documentIds,
        sent.comment,
        sent.revisionDueAt,
        sent.expectedSubmissionIds,
      );
      if (result.status !== "returned") return refused(result.status);
      return {
        status: 200,
        body: {
          items: result.items.map((item) =>
            item.outcome === "returned"
              ? {
                  documentId: item.documentId,
                  outcome: item.outcome,
                  return: { ...item.return, state: "returned_for_revision" },
                }
              : item,
          ),
        },
      };
    },
    // KONZ-NASTAVA-SRV: each work returned now is one submission returned.
    after(token, response, _assignmentId, body) {
      const returned = returnedWorksOf(body);
      if (returned.length > 0) {
        recordTeaching(token, response, "submission_returned", "work", returned);
      }
    },
  });
}

export function createCommentsPublishRoute(
  port: CommentsPublishOnWorks,
  accountOf?: AccountOf,
): Route {
  return bulkRoute<PublishSent>({
    contractId: "teacher.comments-publish.post",
    accountOf,
    idsOf: (sent) => sent.documentIds,
    // Without the submissions the form is the one of the keys used before ARH-C1.
    canonical: (sent) =>
      sent.expectedSubmissionIds === undefined
        ? sent.documentIds
        : [sent.documentIds, sent.expectedSubmissionIds],
    async run(token, assignmentId, sent) {
      if (
        sent.expectedSubmissionIds !== undefined &&
        sent.expectedSubmissionIds.length !== sent.documentIds.length
      ) {
        return refused("invalid");
      }
      const result = await port.publishOnWorks(
        token,
        assignmentId,
        sent.documentIds,
        sent.expectedSubmissionIds,
      );
      if (result.status !== "published") return refused(result.status);
      return { status: 200, body: { items: result.items } };
    },
  });
}
