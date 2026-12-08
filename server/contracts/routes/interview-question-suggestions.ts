import { Type } from "@sinclair/typebox";

import { closed, defineRoute, error } from "../schema/index.ts";

import { CODE_POINT, END } from "./teacher.ts";

// PROC-RAZGOVOR-SRV (Ductus#2064; Daniel 8. 12. 2026.; contract
// docs/contracts/interview-question-suggestions-v1.md): the teacher or mentor
// of a submitted work asks the assistant to suggest questions for a short
// oral conversation about the work. The answer is an unreliable suggestion
// the teacher edits (C-35, C-37); nothing is stored. What the teacher keeps
// is saved with work.interview-questions.post, which the student reads as
// before (C-4). The suggestion is never a grade, a score, a ranking, a
// decision or a statement about authorship (C-9, C-32, C-33), and no field
// here can carry one.
const DocumentId = Type.String({
  pattern: `^(?!\\s)(?:${CODE_POINT}|[^\\u0000-\\u001f\\u007f-\\u009f\\uD800-\\uDFFF]){1,256}(?<!\\s)${END}`,
});

/** At most this many questions in one suggestion; the instructions ask for 5 to 8. */
export const INTERVIEW_SUGGESTION_MAX_QUESTIONS = 8;

export const workInterviewQuestionSuggestionsPost = defineRoute({
  id: "work.interview-question-suggestions.post",
  method: "POST",
  path: "/api/v1/works/{documentId}/interview/question-suggestions",
  inventory: "app/api/works/[documentId]/interview/question-suggestions/route.ts",
  access: "course_teacher",
  summary:
    "A teacher or mentor of a submitted work asks the assistant for questions for a short oral conversation about the work: one to eight open questions about its arguments, sources and method, made only from the text of the submitted revision (nothing of the writing process is sent). The questions are an unreliable suggestion for the teacher to edit; nothing is stored, and the questions the teacher keeps are saved with work.interview-questions.post. No body. The provider and the model come from the server's configuration; a server without a provider, or an institution without a published cost configuration, is 503 ai_disabled. A request over the institution's limits is 409 ai_budget_exceeded. A work without a live submission is 409 work_not_submitted. The student of the work, another teacher's work and an unknown or malformed id are the same 404. A provider failure or an answer without a usable question is 503 unavailable.",
  request: {
    params: closed({ documentId: DocumentId }),
  },
  responses: [
    {
      status: 200,
      description: "the suggested questions",
      body: closed({
        /** The submitted revision whose text was sent. */
        revision: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }),
        /** True when the text was longer than the limit and only its beginning was sent. */
        truncated: Type.Boolean(),
        questions: Type.Array(Type.String({ minLength: 1, maxLength: 2000 }), {
          minItems: 1,
          maxItems: INTERVIEW_SUGGESTION_MAX_QUESTIONS,
        }),
      }),
    },
  ],
  errors: [
    error(401, "unauthorized"),
    error(403, "origin_missing"),
    error(403, "origin_mismatch"),
    error(403, "cross_site"),
    error(404, "not_found"),
    error(409, "work_not_submitted"),
    error(409, "ai_budget_exceeded"),
    error(503, "ai_disabled"),
    error(503, "unavailable"),
  ],
});

export const workInterviewQuestionSuggestionRoutes = [
  workInterviewQuestionSuggestionsPost,
] as const;
