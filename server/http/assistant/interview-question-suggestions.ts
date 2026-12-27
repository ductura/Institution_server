// POST /api/v1/works/{documentId}/interview/question-suggestions
// (work.interview-question-suggestions.post), PROC-RAZGOVOR-SRV (Ductus#2064;
// Daniel 8. 12. 2026.; contract docs/contracts/interview-question-suggestions-v1.md).
//
// The teacher or mentor of a submitted work asks the assistant to suggest
// questions for a short oral conversation about the work. The order:
//   1. the session (401) and the path id (an id that is not one is the same
//      404 as another's work, C-23);
//   2. the reservation (assistant.begin_interview_suggestion): the relation
//      (the student, a stranger and an unknown work are the same 404), the
//      institution's cost configuration (503 ai_disabled) and its limits
//      (409 ai_budget_exceeded); committed before the provider is called;
//   3. a server without a provider releases it and answers 503 ai_disabled
//      (P6: there is no other provider);
//   4. the text of the submitted revision, verified against its hash; a work
//      without a live submission is 409 work_not_submitted. Every refusal
//      after the reservation releases it;
//   5. one call of the one provider of the server's configuration, with the
//      instructions from code and the text of the work as the only data part,
//      no tool (interviewQuestionsPortInput: nothing of the writing process,
//      no name, no id, N-2, C-32). The adapter asks the provider not to store
//      the request (store: false, C-38);
//   6. the end of the reservation at the reported amount (the whole
//      reservation when the outcome is unknown), then the questions, or 503
//      unavailable when the provider failed or none is usable.
//
// Nothing is stored but the cost row: the questions go back to the teacher as
// a suggestion to edit (C-35, C-37); what is kept is saved with
// work.interview-questions.post and the student reads it there (C-4).
import { Value } from "@sinclair/typebox/value";

import { isWorkId, ROUTES, workIdFromPath } from "../../contracts/index.ts";
import {
  createInterviewQuestionSuggestions,
  type InterviewQuestionSuggestions,
  type WithActor,
} from "../../database/index.ts";
import { verifyVersionedDocumentSnapshot } from "../../evidence/index.ts";
import {
  INTERVIEW_QUESTION_MAX_CODE_POINTS,
  interviewQuestionsPortInput,
  parseInterviewQuestions,
  pseudonymizingPort,
  workTextOf,
  type AssistantPort,
  type AssistantPortInput,
  type AssistantPortOutcome,
} from "../../external/assistant/index.ts";
import { liveSessionTokenFromCookie } from "../../session/index.ts";

import { reportServerError, requestIdOf, sendJson, sendProblem, type Route } from "../index.ts";

import {
  NO_KNOWN_NAMES,
  PORT_TIMEOUT_MS,
  PRODUCTION_ASSISTANT_PROVIDER,
  workNamesFrom,
  type AssistantProvider,
  type WorkNamesReader,
} from "./index.ts";

export type InterviewQuestionSuggestionRouteDeps = {
  readonly suggestions: InterviewQuestionSuggestions;
  readonly provider: AssistantProvider | null;
  /**
   * The names masked before the provider (AI-PSEUDONIMIZACIJA-SRV): the
   * caller's own and the student who wrote the work. Absent: none known; the
   * names the work labels on its title page, e-mail, OIB and JMBAG are still
   * masked.
   */
  readonly names?: WorkNamesReader;
  readonly portTimeoutMs?: number;
};

/** One call of the port, bounded in time; a port that throws is an abort. */
async function callPort(
  port: AssistantPort,
  input: AssistantPortInput,
  timeoutMs: number,
): Promise<AssistantPortOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<AssistantPortOutcome>((resolve) => {
    timer = setTimeout(() => resolve({ kind: "timeout" }), timeoutMs);
  });
  try {
    return await Promise.race([
      Promise.resolve()
        .then(() => port.complete(input))
        .catch((): AssistantPortOutcome => ({ kind: "aborted" })),
      timeout,
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** The amount to settle at: the reported one, or null (the whole reservation). */
function spentOf(outcome: AssistantPortOutcome): bigint | null {
  if (outcome.kind === "success" || outcome.kind === "tool_calls") return outcome.actualMicro;
  if (outcome.kind === "provider_error") return outcome.actualMicro ?? null;
  return null;
}

/** The plain text of the verified canonical document, or null. */
function textOf(canonical: string): string | null {
  try {
    const text = workTextOf(JSON.parse(canonical) as unknown);
    return text.trim() === "" ? null : text;
  } catch {
    return null;
  }
}

/** The port input of the text, or null when its bounds refuse it. */
function portInputOf(
  workText: string,
  modelId: string,
): ReturnType<typeof interviewQuestionsPortInput> | null {
  try {
    return interviewQuestionsPortInput(workText, modelId);
  } catch {
    return null;
  }
}

export function createInterviewQuestionSuggestionRoutes(
  deps: InterviewQuestionSuggestionRouteDeps,
): Route[] {
  const contract = ROUTES.find((route) => route.id === "work.interview-question-suggestions.post");
  const body = contract?.responses.find((r) => r.status === 200)?.body;
  if (contract === undefined || body === undefined)
    throw new Error("no contract work.interview-question-suggestions.post");
  const { suggestions } = deps;
  return [
    {
      contract,
      async handle(request, response, params) {
        const token = liveSessionTokenFromCookie(request.headers.cookie);
        if (token === undefined) return sendProblem(response, 401, "unauthorized");
        const documentId = workIdFromPath(params?.documentId ?? "");
        if (documentId === null || !isWorkId(documentId)) {
          return sendProblem(response, 404, "not_found");
        }
        try {
          // The row names the provider, so the institution's usage puts the
          // cost under it (NF-O-POTROSNJA-SRV); none is ai_disabled.
          const begun = await suggestions.begin(
            token,
            documentId,
            deps.provider?.config.provider.providerId ?? null,
          );
          if (begun.status === "unauthenticated") return sendProblem(response, 401, "unauthorized");
          if (begun.status === "not_found") return sendProblem(response, 404, "not_found");
          if (begun.status === "ai_disabled") return sendProblem(response, 503, "ai_disabled");
          if (begun.status === "budget_exceeded") {
            return sendProblem(response, 409, "ai_budget_exceeded");
          }
          if (begun.status !== "ok") return sendProblem(response, 503, "unavailable");
          const { requestId } = begun;
          const release = async () => {
            await suggestions.finish(token, requestId, false, null);
          };
          // P6: no provider, no call; there is no other provider to try. The
          // session and the relation were decided first, so an ended session
          // is still 401 and another's work still 404.
          const provider = deps.provider;
          if (provider === null) {
            await release();
            return sendProblem(response, 503, "ai_disabled");
          }

          const submitted = await suggestions.submittedText(token, documentId);
          if (submitted.status !== "ok") {
            await release();
            if (submitted.status === "unauthenticated") {
              return sendProblem(response, 401, "unauthorized");
            }
            if (submitted.status === "not_found") return sendProblem(response, 404, "not_found");
            if (submitted.status === "not_submitted") {
              return sendProblem(response, 409, "work_not_submitted");
            }
            return sendProblem(response, 503, "unavailable");
          }
          const checked = await verifyVersionedDocumentSnapshot(
            Buffer.from(submitted.body, "utf8"),
          );
          const workText =
            checked.ok && checked.sha256 === submitted.hash ? textOf(checked.text) : null;
          if (workText === null) {
            await release();
            return sendProblem(response, 503, "unavailable");
          }

          // The names to mask, read before the provider is called: a failed
          // read sends nothing.
          const names = await (deps.names ?? NO_KNOWN_NAMES)(token, documentId);
          if (names.status !== "ok") {
            await release();
            if (names.status === "unauthenticated")
              return sendProblem(response, 401, "unauthorized");
            return sendProblem(response, 503, "unavailable");
          }
          const prepared = portInputOf(workText, provider.config.provider.modelId);
          if (prepared === null) {
            await release();
            return sendProblem(response, 503, "unavailable");
          }
          const { input, truncated } = prepared;
          // The answer is JSON: it is parsed masked and each question restored.
          const masked = pseudonymizingPort(provider.port, names.names, { restore: false });
          const outcome = await callPort(masked, input, deps.portTimeoutMs ?? PORT_TIMEOUT_MS);
          const finished = await suggestions.finish(token, requestId, true, spentOf(outcome));
          if (finished.status !== "ok") {
            // The reservation stays counted: never below what was spent.
            reportServerError(
              "route",
              new Error("interview suggestion not settled"),
              requestIdOf(response),
              contract.id,
            );
          }
          const parsed = outcome.kind === "success" ? parseInterviewQuestions(outcome.text) : null;
          if (parsed === null || !parsed.ok) return sendProblem(response, 503, "unavailable");
          // A question that grows past the contract once restored is dropped,
          // as the parser drops one that is too long.
          const questions = parsed.questions
            .map((question) => masked.pseudonymizer.restore(question))
            .filter((question) => [...question].length <= INTERVIEW_QUESTION_MAX_CODE_POINTS);
          if (questions.length === 0) return sendProblem(response, 503, "unavailable");
          const answer = { revision: submitted.revision, truncated, questions };
          if (Value.Check(body, answer)) return sendJson(response, 200, answer);
          reportServerError(
            "route",
            new Error("answer outside the contract"),
            requestIdOf(response),
            contract.id,
          );
        } catch (error) {
          reportServerError("route", error, requestIdOf(response), contract.id);
        }
        return sendProblem(response, 503, "unavailable");
      },
    },
  ];
}

/**
 * The production route over main's withActor and the server's provider (null
 * without a key: every request answers 503 ai_disabled after the relation).
 */
export function createInterviewQuestionSuggestionRoutesFor(
  main: { withActor: WithActor },
  provider: AssistantProvider | null = PRODUCTION_ASSISTANT_PROVIDER,
): Route[] {
  return createInterviewQuestionSuggestionRoutes({
    suggestions: createInterviewQuestionSuggestions(main.withActor),
    names: workNamesFrom(main.withActor),
    provider,
  });
}
