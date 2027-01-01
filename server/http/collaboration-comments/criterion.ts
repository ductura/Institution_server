// OC-22: the HTTP edge of POST /api/v1/comment-criteria
// (collaboration.comment-criterion.post). The teacher of the work links a
// thread a teacher opened, a draft of their own too, to one criterion of the
// rubric in force, or removes the link (criterion null). The edge is
// thread-write.ts; the RPC of migration 20270102030000 decides the relation
// (404, the student owner 403), the criterion (422) and the state (409). It
// writes no level, points or grade.
import type { WithActor } from "../../database/index.ts";

import type { Route } from "../index.ts";

import { createThreadWriteRoute } from "./thread-write.ts";

export const SET_CRITERION =
  "SELECT collaboration.set_comment_thread_criterion($1, $2, $3::integer, $4)";

type CriterionInput = {
  criterion: { rubricVersion: number; criterionId: string } | null;
  documentId: string;
  threadId: string;
};

export const createCommentCriterionRouteFor = (main: { withActor: WithActor }): Route =>
  createThreadWriteRoute<CriterionInput>(
    "collaboration.comment-criterion.post",
    main,
    (tx, { criterion, documentId, threadId }) =>
      tx.query(SET_CRITERION, [
        documentId,
        threadId,
        criterion?.rubricVersion ?? null,
        criterion?.criterionId ?? null,
      ]),
  );
