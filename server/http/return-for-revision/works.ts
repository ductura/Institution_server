// NF-N-SKUPNO-SRV (Ductus#2064): POST /api/v1/teacher/assignments/{assignmentId}/returns-for-revision
// (teacher.returns-for-revision.post) and .../comments-publish (teacher.comments-publish.post): the
// teacher returns several works of the assignment for revision, or publishes the own drafts on
// them. The edge is bulk.ts; the rules are the ports' (server/database/return-for-revision/bulk.ts,
// server/database/comment-delay/on-works.ts). A port's refusal of the whole request is 404, its
// invalid 422 and its conflict 409; nothing of the request is written then.
import type { CommentsPublishOnWorks, ReturnsForRevision } from "../../database/index.ts";
import type { Route } from "../index.ts";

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

export function createReturnsForRevisionRoute(port: ReturnsForRevision): Route {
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
