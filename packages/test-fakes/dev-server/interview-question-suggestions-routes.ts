// PROC-RAZGOVOR-SRV: suggested questions for the conversation about a
// submitted work, in the dev fake server. As the production server without a
// provider key (PRACTICE_FEEDBACK_HANDLERS), a teacher or mentor who reads the
// work gets 503 ai_disabled after the relation; the student who owns it and
// anyone else get 404, and no session 401.
import type { Handlers } from "./server.ts";
import { readerOf } from "./state.ts";

export const INTERVIEW_QUESTION_SUGGESTION_HANDLERS: Handlers = {
  "work.interview-question-suggestions.post": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    return { error: "ai_disabled" };
  },
};
