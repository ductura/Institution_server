// NTE-PLO-1-SRV: what waits for a teacher, in the dev fake server. The dev
// state holds no submitted works, deadline requests, mentorship requests or
// messages for this list, so a teacher gets the four lists empty; the rules of
// who reads which row are the database's (pgTAP 428).
import type { Handlers } from "./server.ts";

export const PENDING_SUMMARY_HANDLERS: Handlers = {
  "teacher.pending-summary.get": ({ account }) => {
    if (account === null) return { error: "unauthorized" };
    if (!account.roles.includes("teacher")) return { error: "forbidden" };
    const none = { total: 0, items: [] };
    return {
      status: 200,
      body: {
        works: { ...none, late: 0 },
        deadlineRequests: none,
        mentorshipRequests: none,
        questions: none,
      },
    };
  },
};
