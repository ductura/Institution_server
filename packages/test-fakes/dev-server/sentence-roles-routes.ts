// The roles of the sentences of a submitted work on the dev fake server
// (RAZ-4-ULOGE-UGOVOR-SRV). As the production server while no model is
// released: a teacher who reads the work (readerOf) gets 409
// work_not_submitted before the submission and 409 model_not_released after
// it; the student who owns the work and anyone else get 404. The answer with
// roles is the vector of the contract fake server.
import type { Handlers } from "./server.ts";
import { readerOf } from "./state.ts";

export const SENTENCE_ROLES_HANDLERS: Handlers = {
  "work.sentence-roles.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    if (readerOf(state, work, account) !== "teacher") return { error: "not_found" };
    if (work!.submittedAt === null) return { error: "work_not_submitted" };
    return { error: "model_not_released" };
  },
};
