// The autotyper flag on the dev fake server (A1-AUTOTIPKAC-ZASTAVICA, C14):
// the owner and the readers of a work (readerOf) read it; anyone else gets 404.
// The fake has no faculty setting, so the flag is what every institution has
// by default: off, nothing judged. The real rule is server/review-flags.
import type { Handlers } from "./server.ts";
import { readerOf } from "./state.ts";

const OFF = {
  enabled: false,
  rule: "rhythm-uniformity-v1",
  forReview: false,
  burstsChecked: 0,
  machineLikeBursts: 0,
} as const;

export const AUTOTYPER_FLAG_HANDLERS: Handlers = {
  "work.autotyper-flag.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) === null) return { error: "not_found" };
    return { status: 200, body: { ...OFF } };
  },
};
