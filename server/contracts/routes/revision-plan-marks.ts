// SRV-PLAN-DORADE (Ductus#2071; Lab-editor proposal of 12 Dec 2026,
// c.7660784257, B.8, prototype of the teacher's review DAN-1622): the revision
// plan with marked comments, built on the NAST-4 plan (teacher-editor.ts) and
// the revision requests, not beside them.
//
//   work.marked-revision-plans.post   the teacher of the work confirms a plan whose
//                                     items carry a label, a priority and optionally
//                                     the revision request they come from
//   work.revision-plan-marks.get      the marks of every plan and the review requests
//                                     (both sides; the plans themselves stay
//                                     work.revision-plans.get)
//   work.revision-plan-review.post    the student who owns the work asks for a new
//                                     review of the newest plan: it is the next round
//                                     of collaboration.revision-send.post itself
//
// Another's, an unknown or a malformed work or plan, and the other side of the
// relation, are 404 (C-23), as the plan routes. Identity and author are never
// in a body; times are whole UTC minutes (D-24). A mark and a review are only
// added (migration 20261223670000_collaboration_revision_plan_marks.sql).
import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { RequestKeyWithoutConflict } from "./request-key.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";
import {
  REVISION_PLAN_ITEM_TEXT_MAX,
  REVISION_PLAN_ITEMS_MAX,
  REVISION_PLANS_MAX,
} from "./teacher-editor.ts";

const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

/** The label of a marked item: what kind of revision it asks for. */
export const REVISION_PLAN_LABELS = [
  "content",
  "structure",
  "sources",
  "language",
  "formatting",
] as const;
/** The priority of a marked item, highest first. */
export const REVISION_PLAN_PRIORITIES = ["required", "recommended", "optional"] as const;
/** The message of a review request: the revision text rule (collaboration.is_revision_text). */
export const REVISION_PLAN_REVIEW_MESSAGE_MAX = 2000;

/** 1 to max code points with a non-space; NFC, control and bidi characters stay the server's (422). */
const Text = (max: number) =>
  Type.String({ pattern: `^(?=[\\s\\S]*\\S)(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){1,${max}}${END}` });
const Uuid = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
const BlockId = Type.String({
  pattern: `^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}${END}`,
});
const Revision = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const Minute = Type.String({ pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:00\\.000Z${END}` });
const Round = Type.Integer({ minimum: 1, maximum: 1000 });
const Label = literals(REVISION_PLAN_LABELS);
const Priority = literals(REVISION_PLAN_PRIORITIES);

const json = { contentType: "application/json" } as const;
const READ_ERRORS = [
  error(401, "unauthorized"),
  error(404, "not_found"),
  error(503, "unavailable"),
] as const;
const WRITE_ERRORS = [
  ...MUTATION_GUARD,
  ...READ_ERRORS,
  error(415, "unsupported_media_type"),
  error(400, "invalid_json"),
  error(422, "invalid_input"),
] as const;

export const RevisionPlanMark = closed({
  planId: Uuid,
  itemId: Uuid,
  /** The revision request of the same work the item comes from; null for an item of its own. */
  requestId: Type.Union([Uuid, Type.Null()]),
  label: Label,
  priority: Priority,
});
export const RevisionPlanReview = closed({
  planId: Uuid,
  /** The round of the work the request opened (the same counter as collaboration.revision-send.post). */
  round: Round,
  requestedAt: Minute,
});
export const MarkedRevisionPlanItem = closed({
  id: Uuid,
  position: Type.Integer({ minimum: 1, maximum: REVISION_PLAN_ITEMS_MAX }),
  text: Text(REVISION_PLAN_ITEM_TEXT_MAX),
  nodeId: Type.Union([BlockId, Type.Null()]),
  requestId: Type.Union([Uuid, Type.Null()]),
  label: Label,
  priority: Priority,
});
export const MarkedRevisionPlan = closed({
  id: Uuid,
  revision: Revision,
  createdAt: Minute,
  items: Type.Array(MarkedRevisionPlanItem, { minItems: 1, maxItems: REVISION_PLAN_ITEMS_MAX }),
});

export const markedRevisionPlansPost = defineRoute({
  id: "work.marked-revision-plans.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/marked-revision-plans",
  inventory: "app/api/works/[documentId]/marked-revision-plans/route.ts",
  access: "course_teacher",
  summary: `The teacher of the work confirms a revision plan whose items are marked: exactly {revision, items}, items 1 to ${REVISION_PLAN_ITEMS_MAX} of {text, nodeId?, requestId?, label, priority}, at most 16 KiB. text and nodeId are those of work.revision-plans.post, and the plan is the same plan (work.revision-plans.get lists it, the steps of its items are work.revision-plan-steps.post). label is one of ${REVISION_PLAN_LABELS.join(", ")}; priority one of ${REVISION_PLAN_PRIORITIES.join(", ")}; requestId, when given and not null, an open or reopened revision request of the same work, each at most once a plan. Anything else, and more than ${REVISION_PLANS_MAX} plans a work, is 422. The student and anyone else get 404. Answers 201 with the plan and its marks; a plan and its marks are never changed.`,
  request: {
    ...json,
    maxBodyBytes: 16 * 1024,
    params: closed({ documentId: WorkId }),
    body: closed({
      requestKey: RequestKeyWithoutConflict,
      revision: Revision,
      items: Type.Array(
        closed({
          text: Text(REVISION_PLAN_ITEM_TEXT_MAX),
          nodeId: Type.Optional(Type.Union([BlockId, Type.Null()])),
          requestId: Type.Optional(Type.Union([Uuid, Type.Null()])),
          label: Label,
          priority: Priority,
        }),
        { minItems: 1, maxItems: REVISION_PLAN_ITEMS_MAX },
      ),
    }),
  },
  responses: [
    { status: 201, description: "the confirmed plan with its marks", body: MarkedRevisionPlan },
  ],
  errors: WRITE_ERRORS,
});

export const revisionPlanMarksGet = defineRoute({
  id: "work.revision-plan-marks.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/revision-plan-marks",
  inventory: "app/api/works/[documentId]/revision-plan-marks/route.ts",
  access: "owner_or_course_teacher",
  summary:
    "The marks of the revision plans of a work (plan by plan, item by item) and the student's review requests (by round). The same answer for the student who owns the work and the teacher of the work; the plans themselves are work.revision-plans.get. An item of a plan confirmed without marks has no mark. Another's, an unknown or a malformed work is 404.",
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the marks and the review requests, possibly none",
      body: closed({
        marks: Type.Array(RevisionPlanMark, {
          maxItems: REVISION_PLANS_MAX * REVISION_PLAN_ITEMS_MAX,
        }),
        reviews: Type.Array(RevisionPlanReview, { maxItems: REVISION_PLANS_MAX }),
      }),
    },
  ],
  errors: READ_ERRORS,
});

export const revisionPlanReviewPost = defineRoute({
  id: "work.revision-plan-review.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/revision-plans/{planId}/review",
  inventory: "app/api/works/[documentId]/revision-plans/[planId]/review/route.ts",
  access: "student_owner",
  summary: `The student who owns the work asks for a new review of the newest revision plan of the work: exactly {message}, a message to the teacher (1 to ${REVISION_PLAN_REVIEW_MESSAGE_MAX} code points, the revision text rule) or null, at most 8 KiB. It is the send of the revision itself (collaboration.revision-send.post): it opens the next round of the work, under the same rule, so it needs a revision request opened or reopened since the previous round, and the work must not be submitted; otherwise 409, as for a plan that is not the newest or was already reviewed. The teacher of the work, anyone else, an unknown work and a plan of another work are 404. Answers 201 {planId, round, requestedAt}.`,
  request: {
    ...json,
    maxBodyBytes: 8 * 1024,
    params: closed({ documentId: WorkId, planId: Uuid }),
    body: closed({
      message: Type.Union([Text(REVISION_PLAN_REVIEW_MESSAGE_MAX), Type.Null()]),
    }),
  },
  responses: [{ status: 201, description: "the review request", body: RevisionPlanReview }],
  errors: [...WRITE_ERRORS, error(409, "conflict")],
});

export const revisionPlanMarksRoutes = [
  markedRevisionPlansPost,
  revisionPlanMarksGet,
  revisionPlanReviewPost,
] as const;
