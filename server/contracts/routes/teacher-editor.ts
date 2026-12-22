// SRV-ED-1 srv-ed-1-predlosci-plan-zapisnik (Ductus#2071 c.7666470362; LAB-EDITOR
// c.7666424185 §3): what the teacher editor kept only in the browser.
//
//   teacher.comment-bank-usage.get     how often each own template was used ("Moji komentari")
//   teacher.comment-bank-use.post      count one use of an own or a shared template
//   work.revision-plans.get            the revision plans of a work with their steps (NAST-4)
//   work.revision-plans.post           the teacher of the work confirms a plan
//   work.revision-plan-steps.post      the next step of an item: response or decision
//
// The templates are the caller's own and those a co-teacher shares with a course
// the caller teaches; a student sees none (D-130). A plan is read by the teacher of
// the work and the student who owns it alike (C-23). Another's, an unknown or a
// malformed work, plan, item or template is 404. Identity and author are never
// in a body; times are whole UTC minutes (D-24). A plan, an item and a step are
// only added (migration 20261223420000_teacher_editor_server_state.sql).
import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { RequestKeyWithoutConflict } from "./request-key.ts";
import { MUTATION_GUARD } from "./shared.ts";
import { CODE_POINT, END } from "./teacher.ts";
import { RequestKeyWithConflict } from "./request-key.ts";

export const REVISION_PLAN_ITEMS_MAX = 30;
export const REVISION_PLAN_ITEM_TEXT_MAX = 1000;
export const REVISION_PLAN_REASON_MAX = 2000;
export const REVISION_PLANS_MAX = 100;
export const REVISION_PLAN_STEPS_MAX = 200;
export const COMMENT_BANK_MAX = 200;

/** 1 to max code points with a non-space; NFC, control and bidi characters stay the server's (422). */
const Text = (max: number) =>
  Type.String({ pattern: `^(?=[\\s\\S]*\\S)(?:${CODE_POINT}|[^\\uD800-\\uDFFF]){1,${max}}${END}` });
const Uuid = Type.String({
  pattern: `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}${END}`,
});
const WorkId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});
/** A block of the work, as a text anchor's nodeId. */
const BlockId = Type.String({
  pattern: `^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}${END}`,
});
const Revision = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER });
const Minute = Type.String({ pattern: `^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:00\\.000Z${END}` });
const Uses = Type.Integer({ minimum: 0, maximum: 2_147_483_647 });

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

// "Moji komentari" ------------------------------------------------------------

export const TemplateUsage = closed({
  id: Uuid,
  useCount: Uses,
  /** The whole UTC minute of the last use; null for a template never used. */
  lastUsedAt: Type.Union([Minute, Type.Null()]),
});

export const teacherCommentBankUsageGet = defineRoute({
  id: "teacher.comment-bank-usage.get",
  method: "GET",
  path: "/api/v1/teacher/comment-bank-usage",
  inventory: "app/api/teacher/comment-bank-usage/route.ts",
  access: "teacher",
  summary:
    "How often each entry of the caller's comment bank was used, the most used first (then the latest use, then the oldest entry): {id, useCount, lastUsedAt}. Only the caller's own entries; an entry never used has 0 and null. No one else, a student included, reads it.",
  description:
    "The entries are the ones teacher.comment-bank.get lists for the same header: the caller's own alone, and with Prefer: include-shared-entries also the ones a co-teacher shares. Every count is the caller's own: what others used is never in it.",
  request: {},
  responses: [
    {
      status: 200,
      description: "the counts, possibly none",
      body: closed({ entries: Type.Array(TemplateUsage, { maxItems: COMMENT_BANK_MAX }) }),
    },
  ],
  errors: [error(401, "unauthorized"), error(503, "unavailable")],
});

export const teacherCommentBankUsePost = defineRoute({
  id: "teacher.comment-bank-use.post",
  method: "POST",
  path: "/api/v1/teacher/comment-bank/{entryId}/uses",
  inventory: "app/api/teacher/comment-bank/[entryId]/uses/route.ts",
  access: "teacher",
  summary:
    "Counts one use of an entry of the caller's comment bank, after a comment made from it was added; no body. Answers the new count and the minute of this use. Another teacher's entry and one that is not there answer 404.",
  description:
    "An entry a co-teacher shares with a course both teach can be used too. The use is counted for the caller alone and does not change the owner's count.",
  request: { params: closed({ entryId: Uuid }) },
  responses: [{ status: 200, description: "the entry's count", body: TemplateUsage }],
  errors: [...MUTATION_GUARD, ...READ_ERRORS],
});

// NAST-4 plan dorade ------------------------------------------------------------

const ResponseState = Type.Union([Type.Literal("revised"), Type.Literal("kept")]);
const DecisionState = Type.Union([Type.Literal("accepted"), Type.Literal("returned")]);
export const RevisionPlanStep = closed({
  seq: Type.Integer({ minimum: 1, maximum: REVISION_PLAN_STEPS_MAX }),
  /** response: the student who owns the work; decision: the teacher of the work. */
  kind: Type.Union([Type.Literal("response"), Type.Literal("decision")]),
  state: Type.Union([ResponseState, DecisionState]),
  /** The student's note (optional), the reason of a return (required); null with accepted. */
  text: Type.Union([Text(REVISION_PLAN_REASON_MAX), Type.Null()]),
  createdAt: Minute,
});
export const RevisionPlanItem = closed({
  id: Uuid,
  position: Type.Integer({ minimum: 1, maximum: REVISION_PLAN_ITEMS_MAX }),
  text: Text(REVISION_PLAN_ITEM_TEXT_MAX),
  nodeId: Type.Union([BlockId, Type.Null()]),
  threadId: Type.Optional(Uuid),
  steps: Type.Array(RevisionPlanStep, { maxItems: REVISION_PLAN_STEPS_MAX }),
});
export const RevisionPlan = closed({
  id: Uuid,
  revision: Revision,
  createdAt: Minute,
  items: Type.Array(RevisionPlanItem, { minItems: 1, maxItems: REVISION_PLAN_ITEMS_MAX }),
});

export const revisionPlansGet = defineRoute({
  id: "work.revision-plans.get",
  method: "GET",
  path: "/api/v1/works/{documentId}/revision-plans",
  inventory: "app/api/works/[documentId]/revision-plans/route.ts",
  access: "owner_or_course_teacher",
  summary: `The revision plans of a work, oldest first, each item in order with its steps in order. The same list for the student who owns the work and the teacher of the work; another's, an unknown or a malformed work is 404.`,
  request: { params: closed({ documentId: WorkId }) },
  responses: [
    {
      status: 200,
      description: "the plans, possibly none",
      body: closed({
        linked: Type.Optional(Type.Literal(true)),
        plans: Type.Array(RevisionPlan, { maxItems: REVISION_PLANS_MAX }),
      }),
    },
  ],
  errors: READ_ERRORS,
});

export const revisionPlansPost = defineRoute({
  id: "work.revision-plans.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/revision-plans",
  inventory: "app/api/works/[documentId]/revision-plans/route.ts",
  access: "course_teacher",
  summary: `The teacher of the work confirms a revision plan for a revision of the same work: exactly {revision, items}, items 1 to ${REVISION_PLAN_ITEMS_MAX} of {text, nodeId?} (text 1 to ${REVISION_PLAN_ITEM_TEXT_MAX} code points, not blank; nodeId a block id or null), at most 16 KiB. A revision of another work, a blank text or more than ${REVISION_PLANS_MAX} plans a work is 422. The student and anyone else get 404. Answers 201 with the plan, whose items have no steps yet; a plan is never changed.`,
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
          threadId: Type.Optional(Uuid),
          nodeId: Type.Optional(Type.Union([BlockId, Type.Null()])),
        }),
        { minItems: 1, maxItems: REVISION_PLAN_ITEMS_MAX },
      ),
    }),
  },
  responses: [{ status: 201, description: "the confirmed plan", body: RevisionPlan }],
  errors: WRITE_ERRORS,
});

export const revisionPlanStepsPost = defineRoute({
  id: "work.revision-plan-steps.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/revision-plans/{planId}/items/{itemId}/steps",
  inventory: "app/api/works/[documentId]/revision-plans/[planId]/items/[itemId]/steps/route.ts",
  access: "owner_or_course_teacher",
  summary: `The next step of an item of a revision plan of the work: {kind, state, text?}, at most 8 KiB. A response (revised or kept, with an optional note) only by the student who owns the work, when the item has no step yet or its last step returned it; a decision (accepted, or returned with a reason) only by the teacher of the work, when the last step is a response. Another order is 409; after accepted nothing follows. The other side, another's work and an item of another plan are 404; a text with accepted, none with returned is 422. Answers 201 with the step.`,
  description:
    "The body also takes an optional requestKey (ARH-S9b). The same requestKey with the same content answers with the step already written, also after later ones; with other content it is 409.",
  request: {
    ...json,
    maxBodyBytes: 8 * 1024,
    params: closed({ documentId: WorkId, planId: Uuid, itemId: Uuid }),
    body: closed({
      kind: Type.Union([Type.Literal("response"), Type.Literal("decision")]),
      state: Type.Union([ResponseState, DecisionState]),
      text: Type.Optional(Text(REVISION_PLAN_REASON_MAX)),
      requestKey: RequestKeyWithConflict,
    }),
  },
  responses: [{ status: 201, description: "the step", body: RevisionPlanStep }],
  errors: [...WRITE_ERRORS, error(409, "conflict")],
});

export const teacherEditorRoutes = [
  teacherCommentBankUsageGet,
  teacherCommentBankUsePost,
  revisionPlansGet,
  revisionPlansPost,
  revisionPlanStepsPost,
] as const;
