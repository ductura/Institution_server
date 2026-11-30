import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { ASSISTANT_REQUEST_MAX_BODY_BYTES } from "./assistant.ts";
import { MUTATION_GUARD } from "./shared.ts";

// FUN-ASISTENT-POVRATNA-SRV (Daniel 29. 11. 2026., FUN2-P4 to P7; Ductus#2063):
// a student of a practice assignment asks the assistant for feedback on one
// paragraph. Open only when the assignment is a practice one and its teacher
// switched the feedback on (P4, P5), through the same provider and the same
// request ledger as every other assistant request (P6, P7): the request goes
// through assistant.begin_request with the purpose practice_feedback and the
// assignment's own catalogue version, and the paragraph and the response are
// recorded in assistant.request and the student's conversation like any other.
// A new route, not a new member of student.assistant-request.post: a new
// outcome there is a major release of @ductura/contracts. Database:
// app.my_practice_feedback_available, assistant.policy_allows (20261221150000).

const Uuid = Type.String({
  pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$",
});

/** The outcomes after the request was recorded that carry no response. */
export const PRACTICE_FEEDBACK_OUTCOMES = [
  "idempotency_conflict",
  "budget_exceeded",
  "in_progress",
  "request_outcome_unknown",
  "provider_failed",
] as const;

const Completed = closed({
  outcome: Type.Literal("completed"),
  requestId: Uuid,
  conversationId: Uuid,
  response: closed({ id: Uuid, text: Type.String({ minLength: 1 }) }),
});
const WithoutResponse = closed({
  outcome: Type.Union(PRACTICE_FEEDBACK_OUTCOMES.map((value) => Type.Literal(value))),
  /** Null only for idempotency_conflict, which leaves no row of its own. */
  requestId: Type.Union([Uuid, Type.Null()]),
  conversationId: Type.Union([Uuid, Type.Null()]),
});

export const PRACTICE_FEEDBACK_BODY = closed({ paragraph: Type.String({ minLength: 1 }) });

export const studentPracticeFeedbackPost = defineRoute({
  id: "student.practice-feedback.post",
  method: "POST",
  path: "/api/v1/student/assignments/{assignmentId}/practice-feedback",
  inventory: "app/api/student/assignments/[assignmentId]/practice-feedback/route.ts",
  access: "student_enrolled",
  summary:
    "A student of a practice assignment asks the assistant for feedback on one paragraph, exactly {paragraph}; the answer is one paragraph. Open only when the assignment is a practice one and its teacher switched the feedback on, its AI policy is not prohibited and not summary only, the institution has a published cost configuration and the course did not switch the assistant off; otherwise 409 practice_feedback_off. The Idempotency-Key header holds a UUID per account: the same key with the same paragraph answers what is already there and never calls the provider again. The provider and the model come from the server's configuration, the same as for every assistant request; a server without a provider answers 503 ai_disabled. The paragraph and the response are recorded in the student's assistant conversation like every other assistant request. 200 carries outcome: completed with the response, or idempotency_conflict, budget_exceeded, in_progress, request_outcome_unknown or provider_failed. A body outside the contract is 422 and a missing, repeated or malformed key 428; neither leaves a row. A refusal of the relation after the check is 403. Another's assignment, an unknown and a malformed id are the same 404 (C-23).",
  request: {
    params: closed({ assignmentId: Type.String({ minLength: 1 }) }),
    contentType: "application/json",
    maxBodyBytes: ASSISTANT_REQUEST_MAX_BODY_BYTES,
    body: PRACTICE_FEEDBACK_BODY,
  },
  responses: [
    {
      status: 200,
      description: "the outcome of the request",
      body: Type.Union([Completed, WithoutResponse]),
      headers: ["cache-control"],
    },
  ],
  errors: [
    ...MUTATION_GUARD,
    error(401, "unauthorized"),
    error(415, "unsupported_media_type"),
    error(428, "precondition_required"),
    error(422, "invalid_input"),
    error(403, "forbidden"),
    error(404, "not_found"),
    error(409, "practice_feedback_off"),
    error(503, "ai_disabled"),
    error(503, "unavailable"),
  ],
});

export const practiceFeedbackRoutes = [studentPracticeFeedbackPost] as const;
