// The explanations of events and checkpoints on the dev fake server
// (work.event-explanations.get and .post): the student who owns the work adds,
// the owner and the readers of the work (readerOf) read the same list oldest
// first, a reader who is not the owner is refused with 403 and anyone else
// with 404. Records are only added; a later one replaces an earlier one by
// naming it (supersedes) and the earlier one stays. The real rules are
// app.add_work_event_explanation and app.work_event_explanations. A note beside
// a sign (paste-sign/<block id>) needs a text that says something, and a reader
// who is not the owner gets it only once the work is submitted. While a
// submission of the work stands, nothing is added or replaced (409, R-4).
import { isPasteSignEventId, parseEventExplanationBody } from "../../../server/domain/index.ts";

import type { Handlers } from "./server.ts";
import { readerOf } from "./state.ts";

/** The nth id: 000000e0 for the records (the fake counts, so a scenario can name the first). */
const idOf = (n: number): string => `000000e0-0000-4000-8000-${String(n).padStart(12, "0")}`;

export const EVENT_EXPLANATION_HANDLERS: Handlers = {
  "work.event-explanations.get": ({ state, account, params }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    const reader = readerOf(state, work, account);
    if (work === undefined || reader === null) return { error: "not_found" };
    const signNotes = reader === "owner" || work.submittedAt !== null;
    const explanations = state.eventExplanations
      .filter((record) => record.documentId === work.documentId)
      .filter((record) => signNotes || !isPasteSignEventId(record.eventId))
      .map(({ documentId: _work, ...record }) => record);
    return { status: 200, body: { explanations } };
  },
  "work.event-explanations.post": ({ state, account, params, body, now }) => {
    if (account === null) return { error: "unauthorized" };
    const work = state.works.find((w) => w.documentId === params.documentId);
    const reader = readerOf(state, work, account);
    if (work === undefined || reader === null) return { error: "not_found" };
    if (reader !== "owner") return { error: "forbidden" };
    const text = body.text ?? null;
    if (text !== null && text.trim() === "") return { error: "invalid_input" };
    if (body.context === "other" && text === null) return { error: "invalid_input" };
    if (isPasteSignEventId(body.eventId) && !parseEventExplanationBody(body).ok) {
      return { error: "invalid_input" };
    }
    // R-4: nothing is added or replaced while a submission of the work stands.
    if (work.submittedAt !== null) return { error: "conflict" };
    const supersedes = body.supersedes ?? null;
    const ofEvent = state.eventExplanations.filter(
      (record) => record.documentId === work.documentId && record.eventId === body.eventId,
    );
    if (supersedes === null) {
      if (ofEvent.length > 0) return { error: "conflict" };
    } else {
      const newest = ofEvent.find(
        (record) =>
          record.explanationId === supersedes &&
          !ofEvent.some((other) => other.supersedes === record.explanationId),
      );
      if (newest === undefined) return { error: "conflict" };
    }
    const record = {
      explanationId: idOf(state.eventExplanations.length + 1),
      eventId: body.eventId,
      context: body.context,
      text,
      supersedes,
      createdAt: now.toISOString(),
    };
    state.eventExplanations.push({ documentId: work.documentId, ...record });
    return {
      status: 201,
      body: { explanationId: record.explanationId, createdAt: record.createdAt },
    };
  },
};
