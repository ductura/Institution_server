// POST /api/v1/student/assignments/{assignmentId}/practice-feedback
// (student.practice-feedback.post), FUN-ASISTENT-POVRATNA-SRV (Daniel
// 29. 11. 2026., FUN2-P4 to P7; Ductus#2063): a student of a practice
// assignment asks the assistant for feedback on one paragraph.
//
// The order: the session (401), the media type (415), the body size, the
// Idempotency-Key (428) and the body {paragraph} (422) before the database,
// so a refusal leaves no row; then whether the feedback is open for this
// student (app.my_practice_feedback_available): another's, an unknown and a
// malformed assignment are the same 404 (C-23). A server without a provider
// answers 503 ai_disabled (P6: there is no other provider to try); a feedback
// that is not open (not a practice assignment, the teacher's switch off, a
// prohibited or summary-only policy, no published cost configuration, the
// course's assistant off) is 409 practice_feedback_off.
//
// After that the request runs exactly the steps of every assistant request
// (runAssistantRequest of ./index.ts): begin_request with the purpose
// practice_feedback and the assignment's own catalogue version, so it is
// recorded in assistant.request, its ledger and the student's conversation
// (P7); mark_sent; the one provider of the server's configuration; complete,
// fail or outcome unknown. Only the instructions differ: one paragraph of
// feedback, no rewrite (composePracticeFeedbackInstructions). No tool is ever
// offered. The database keeps the last word: a switch turned off in between
// makes begin_request refuse with purpose_not_allowed, answered 409.
import { Value } from "@sinclair/typebox/value";

import { ROUTES } from "../../contracts/index.ts";
import {
  createAssistantRequests,
  createPracticeFeedbackPort,
  type PracticeFeedbackPort,
  type AssistantRequests,
  type WithActor,
} from "../../database/index.ts";
import {
  composePracticeFeedbackInstructions,
  parsePracticeFeedbackBody,
  PRACTICE_FEEDBACK_PURPOSE,
  PURPOSE_CATALOG_VERSIONS,
  type AssignmentRules,
  type PurposeCatalogVersion,
} from "../../external/assistant/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import {
  readBodyWithLimit,
  refuse,
  reportServerError,
  requestIdOf,
  sendJson,
  sendProblem,
  type Route,
} from "../index.ts";

import {
  personalNamesFrom,
  PRODUCTION_ASSISTANT_PROVIDER,
  runAssistantRequest,
  type AssistantProvider,
  type InstructionsComposer,
  type PersonalNamesReader,
} from "./index.ts";
import { createPracticeFeedbackSwitchRoutesFor } from "./practice-feedback-switch.ts";
import { practiceNoticeFrom, type PracticeNoticeReader } from "./practice-notice.ts";

export { practiceNoticeFrom, type PracticeNoticeReader } from "./practice-notice.ts";

const BODY_TIMEOUT_MS = 5_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export type PracticeFeedbackRouteDeps = {
  readonly requests: AssistantRequests;
  readonly practice: PracticeFeedbackPort;
  readonly notice: PracticeNoticeReader;
  readonly provider: AssistantProvider | null;
  /** The names masked before the provider (AI-PSEUDONIMIZACIJA-SRV); absent: none known. */
  readonly names?: PersonalNamesReader;
  readonly portTimeoutMs?: number;
};

const compose: InstructionsComposer = (rules, _key, version) =>
  composePracticeFeedbackInstructions(rules, version);

const isCatalogVersion = (value: number): value is PurposeCatalogVersion =>
  (PURPOSE_CATALOG_VERSIONS as readonly number[]).includes(value);

/** The one canonical key of the header, or null when missing, repeated or malformed. */
function keyOf(values: readonly string[] | undefined): string | null {
  const value = values?.length === 1 ? values[0] : undefined;
  return value !== undefined && UUID.test(value) ? value.toLowerCase() : null;
}

export function createPracticeFeedbackRoutes(deps: PracticeFeedbackRouteDeps): Route[] {
  const contract = ROUTES.find((route) => route.id === "student.practice-feedback.post");
  const body = contract?.responses.find((r) => r.status === 200)?.body;
  if (contract === undefined || body === undefined)
    throw new Error("no contract student.practice-feedback.post");
  return [
    {
      contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return refuse(response, 401, "unauthorized");
        const types = request.headersDistinct["content-type"];
        if (
          types?.length !== 1 ||
          types[0]?.split(";")[0]?.trim().toLowerCase() !== "application/json"
        ) {
          return refuse(response, 415, "unsupported_media_type");
        }
        const raw = await readBodyWithLimit(
          request,
          contract.request.maxBodyBytes!,
          BODY_TIMEOUT_MS,
        );
        if (!raw.ok) return refuse(response, raw.status, raw.reason);
        const idempotencyKey = keyOf(request.headersDistinct["idempotency-key"]);
        if (idempotencyKey === null) return sendProblem(response, 428, "precondition_required");
        const parsed = parsePracticeFeedbackBody(raw.bytes);
        if (!parsed.ok) return sendProblem(response, 422, "invalid_input");
        const { paragraph } = parsed;
        const rawId = params?.assignmentId ?? "";
        if (!UUID.test(rawId)) return sendProblem(response, 404, "not_found");
        const assignmentId = rawId.toLowerCase();
        try {
          const open = await deps.practice.available(token, assignmentId);
          if (open.status === "unauthorized") return sendProblem(response, 401, "unauthorized");
          if (open.status !== "read") return sendProblem(response, 404, "not_found");
          // P6: no provider, no request; there is no other provider to try.
          if (deps.provider === null) return sendProblem(response, 503, "ai_disabled");
          if (!open.available) return sendProblem(response, 409, "practice_feedback_off");

          const notice = await deps.notice(token, assignmentId);
          if (notice.status === "unauthenticated")
            return sendProblem(response, 401, "unauthorized");
          if (notice.status === "not_found") return sendProblem(response, 404, "not_found");
          if (notice.status === "ok" && isCatalogVersion(notice.catalogVersion)) {
            const rules: AssignmentRules = notice.rules;
            const answer = await runAssistantRequest(
              {
                requests: deps.requests,
                // Read once above; the run reads the same version again from here.
                rules: async () => ({ status: "ok", rules }),
                provider: deps.provider,
                availability: async () => ({ status: "read", available: true }),
                tools: null,
                ...(deps.names === undefined ? {} : { names: deps.names }),
                ...(deps.portTimeoutMs === undefined ? {} : { portTimeoutMs: deps.portTimeoutMs }),
              },
              deps.provider,
              token,
              {
                idempotencyKey,
                assignmentId,
                conversationId: null,
                purposeCatalogVersion: notice.catalogVersion,
                purposeKey: PRACTICE_FEEDBACK_PURPOSE,
                paragraph,
              },
              compose,
            );
            if ("failure" in answer) {
              if (answer.failure === "unauthorized")
                return sendProblem(response, 401, "unauthorized");
              if (answer.failure === "invalid_request")
                return sendProblem(response, 422, "invalid_input");
            } else if (answer.outcome === "forbidden") {
              return sendProblem(response, 403, "forbidden");
            } else if (answer.outcome === "purpose_not_allowed") {
              return sendProblem(response, 409, "practice_feedback_off");
            } else if (answer.outcome === "ai_disabled") {
              return sendProblem(response, 503, "ai_disabled");
            } else if (Value.Check(body, answer)) {
              return sendJson(response, 200, answer);
            } else {
              reportServerError(
                "route",
                new Error("answer outside the contract"),
                requestIdOf(response),
                contract.id,
              );
            }
          }
        } catch (error) {
          reportServerError("route", error, requestIdOf(response), contract.id);
        }
        return sendProblem(response, 503, "unavailable");
      },
    },
  ];
}

/**
 * The production routes over main's withActor and the server's provider (null
 * without a key: every request answers 503 ai_disabled after the relation),
 * and the teacher's switch of the feedback (teacher.practice-feedback.get, .put).
 */
export function createPracticeFeedbackRoutesFor(
  main: { withActor: WithActor },
  provider: AssistantProvider | null = PRODUCTION_ASSISTANT_PROVIDER,
): Route[] {
  return [
    ...createPracticeFeedbackRoutes({
      requests: createAssistantRequests(main.withActor),
      practice: createPracticeFeedbackPort(main.withActor),
      notice: practiceNoticeFrom(main.withActor),
      names: personalNamesFrom(main.withActor),
      provider,
    }),
    // FUN-ASISTENT-POVRATNA-SRV2: the teacher's switch of the same feedback.
    ...createPracticeFeedbackSwitchRoutesFor(main),
  ];
}
