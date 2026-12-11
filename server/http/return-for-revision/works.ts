// NF-N-SKUPNO-SRV (Ductus#2064): POST /api/v1/teacher/assignments/{assignmentId}/returns-for-revision
// (teacher.returns-for-revision.post) and .../comments-publish (teacher.comments-publish.post): the
// teacher returns several works of the assignment for revision, or publishes the own drafts on
// them. The edge is bulk.ts; the rules are the ports' (server/database/return-for-revision/bulk.ts,
// server/database/comment-delay/on-works.ts). A port's refusal of the whole request is 404, its
// invalid 422 and its conflict 409; nothing of the request is written then.
import type { CommentsPublishOnWorks, ReturnsForRevision } from "../../database/index.ts";
import { NO_TEACHING_RECORD, type Route, type TeachingRecord } from "../index.ts";

import { bulkRoute, type BulkAnswer } from "./bulk.ts";

type ReturnsSent = {
  requestKey: string;
  documentIds: string[];
  comment: string;
  revisionDueAt?: string;
};
type PublishSent = { requestKey: string; documentIds: string[] };

/** A refusal of the whole request by the port, as its problem. */
function refused(status: "unauthorized" | "not_found" | "invalid" | "conflict"): BulkAnswer {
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
  port: ReturnsForRevision,
  recordTeaching: TeachingRecord = NO_TEACHING_RECORD,
): Route {
  return bulkRoute<ReturnsSent>({
    contractId: "teacher.returns-for-revision.post",
    idsOf: (sent) => sent.documentIds,
    canonical: (sent) => [sent.documentIds, sent.comment, sent.revisionDueAt ?? null],
    async run(token, assignmentId, sent) {
      const result = await port.returnWorks(
        token,
        assignmentId,
        sent.documentIds,
        sent.comment,
        sent.revisionDueAt,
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

export function createCommentsPublishRoute(port: CommentsPublishOnWorks): Route {
  return bulkRoute<PublishSent>({
    contractId: "teacher.comments-publish.post",
    idsOf: (sent) => sent.documentIds,
    canonical: (sent) => sent.documentIds,
    async run(token, assignmentId, sent) {
      const result = await port.publishOnWorks(token, assignmentId, sent.documentIds);
      if (result.status !== "published") return refused(result.status);
      return { status: 200, body: { items: result.items } };
    },
  });
}
