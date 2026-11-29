// FUN-ASISTENT-POVRATNA-SRV: feedback of the assistant on a practice
// assignment, in the dev fake server. As in ASSISTANT_HANDLERS
// (assistant-routes.ts), the dev server has no provider, so a student of the
// assignment reads 503 ai_disabled, the answer of a server without a key;
// anyone else reads 404.
import type { Handlers } from "./server.ts";
import { studentAssignments } from "./student-routes.ts";

export const PRACTICE_FEEDBACK_HANDLERS: Handlers = {
  "student.practice-feedback.post": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const assignment = studentAssignments(state, account).find(
      (a) => a.id === params.assignmentId.toLowerCase(),
    );
    if (assignment === undefined) return { error: "not_found" };
    return { error: "ai_disabled" };
  },
};
