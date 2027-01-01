// The review flags on the dev fake server (IDE-F3-SRV-ZASTAVICE-PRAGOVI): only
// a teacher who reads the work (readerOf) reads them; its owner and anyone else
// get 404. The fake records no origin and no rhythm and has no thresholds, so
// every flag is off with the class average suppressed. The real rule is
// server/review-flags.
import { analyticsShown } from "./course-analytics-routes.ts";
import type { Handlers } from "./server.ts";
import { readerOf } from "./state.ts";

const SUPPRESSED = { status: "suppressed" } as const;
const off = (kind: string, unit: string) => ({
  kind,
  measured: null,
  unit,
  threshold: null,
  state: "off",
  classComparison: SUPPRESSED,
});

export const REVIEW_FLAGS_HANDLERS: Handlers = {
  "work.review-flags.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (work === undefined || readerOf(state, work, account) !== "teacher") {
      return { error: "not_found" };
    }
    if (!analyticsShown(state, work, "review_flags")) return { error: "not_found" };
    return {
      status: 200,
      body: {
        rule: "review-flags-v1",
        flags: [
          off("pasted", "percent"),
          off("fast_writing", "inputs_per_minute"),
          off("few_revisions", "changes"),
        ],
      },
    };
  },
};
