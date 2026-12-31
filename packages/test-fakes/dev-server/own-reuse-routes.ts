// ED-NOV-05-SRV: the places where a work repeats the student's own earlier
// submitted work, on the dev fake server. The same matching as the server's,
// over the submitted or last saved text; anyone but the student of both works reads 404.
// The fake keeps no limit on how often it is asked.
import { findOwnReuse } from "../../../server/domain/index.ts";
import { blocksOf } from "../../../server/evidence/index.ts";

import type { Handlers } from "./server.ts";
import type { Work } from "./state.ts";

/** The texts of the blocks as submitted, else as last saved; null when the work is not a text. */
function textsOf(work: Work): string[] | null {
  const blocks = blocksOf(
    work.submittedDocument ?? Buffer.from(work.document, "base64").toString("utf8"),
  );
  return blocks === null ? null : blocks.map(({ text }) => text);
}

export const OWN_REUSE_HANDLERS: Handlers = {
  "student.work-own-reuse.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const own = (id: string) =>
      state.works.find((work) => work.documentId === id && work.studentId === account.id);
    const current = own(params.documentId);
    const earlier = own(params.earlierDocumentId);
    if (current === undefined || earlier === undefined || current === earlier) {
      return { error: "not_found" };
    }
    const [at, before] = [current.submittedAt, earlier.submittedAt];
    if (before === null || (at !== null && at <= before)) return { error: "not_found" };
    const [now, then] = [textsOf(current), textsOf(earlier)];
    if (now === null || then === null) return { error: "invalid_input" };
    const found = findOwnReuse(now, then);
    if (found.status !== "ok") return { error: "too_large" };
    return {
      status: 200,
      headers: { "cache-control": "no-store" },
      body: {
        more: found.more,
        places: found.places.map(({ current: here, earlier: there }) => ({
          current: here,
          earlier: there,
          text: now[here.block]!.slice(here.start, here.end),
        })),
      },
    };
  },
};
