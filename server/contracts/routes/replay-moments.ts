import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { Id } from "./comments.ts";
import { WorkId } from "./versions.ts";

// R-13-SRV (docs/contracts/replay-moments-v1.md): where the comments and the
// declarations of a work stand in its replay. On a route of its own because the
// answer of evidence.replay.post is read strictly by the clients. It names no
// submission and no person, so it holds under anonymous grading too.

const revision = (minimum: 0 | 1) => Type.Integer({ minimum, maximum: Number.MAX_SAFE_INTEGER });

export const workReplayMomentsGet = defineRoute({
  id: "work.replay-moments.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/replay-moments",
  inventory: "app/api/works/[documentId]/replay-moments/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "Where the comments and the declarations of a work stand in its replay. comments has every published comment and reply that is not deleted, in the order of the list of comments, with the revision it stands at: the later of the revision its thread was written on and the last one saved when the five-minute window of the comment began, at most the submitted one; 0 is before the first saved revision. declarations has the submissions that carried a confirmed declaration, by attempt: every one for the student whose work it is, only the live one for the teacher or the mentor, none for a teacher of a seminar group or another member of the team. No text, author, time or id of a submission. The teacher's read is logged as the replay. Everyone else, an unknown and a malformed work get one 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the places, possibly none",
      body: closed({
        comments: Type.Array(closed({ threadId: Id, commentId: Id, revision: revision(0) })),
        declarations: Type.Array(
          closed({
            attempt: Type.Integer({ minimum: 1, maximum: 2_147_483_647 }),
            revision: revision(1),
          }),
        ),
      }),
    },
  ],
  errors: [error(401, "unauthorized"), error(404, "not_found"), error(503, "unavailable")],
});

export const replayMomentsRoutes = [workReplayMomentsGet] as const;
