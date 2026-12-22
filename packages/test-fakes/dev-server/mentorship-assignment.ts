import type { Handlers } from "./server.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

// ARH-S9a: the assignment of a mentorship, for its mentor. The state keeps only what the
// mentorship lists show; the rest of the content is the same for every one, and invented.
export const MENTORSHIP_ASSIGNMENT_HANDLERS: Handlers = {
  "mentorship.assignment.get": ({ account, state, params }) => {
    if (!UUID.test(params.assignmentId)) return { error: "invalid_input" };
    if (account === null) return { error: "unauthorized" };
    const mentorship = state.mentorships.find(
      (item) => item.assignmentId === params.assignmentId.toLowerCase(),
    );
    if (
      mentorship === undefined ||
      mentorship.mentorId !== account.id ||
      !account.roles.includes("teacher")
    ) {
      return { error: "not_found" };
    }
    return {
      status: 200,
      body: {
        assignmentId: mentorship.assignmentId,
        versionNo: 1,
        title: mentorship.title,
        instructions: "Upute za rad s mentorom.",
        workType: mentorship.workType,
        opensAt: "2026-10-01T06:00:00.000Z",
        dueAt: mentorship.dueAt,
        aiPolicy: "prohibited",
        aiPurposes: [],
        evidenceProfile: "basic",
        importAllowed: false,
        wordMin: null,
        wordMax: null,
        isPractice: false,
      },
    };
  },
};
