import { expect, it } from "vitest";

import { createRefusedTransitionRecorder } from "./refused-transition.ts";
import type { WithActor } from "./with-actor.ts";

const REFUSED = {
  documentId: "dok-1",
  clientTransactionId: "zahtjev-1",
  baseRevision: 3,
  predecessorSegmentHash: null,
  sequenceFrom: 5,
  initialDocumentHash: "d".repeat(64),
};

it("hands the facts of the refused transition to the database under the session's token (R-194)", async () => {
  const calls: unknown[] = [];
  const withActor: WithActor = async (token, fn) =>
    fn({
      async query(text, values = []) {
        calls.push([token, text.includes("app.record_refused_transition"), values]);
        return { rows: [{ outcome: "not_continuous" }] as never[], rowCount: 1 };
      },
    });
  await createRefusedTransitionRecorder(withActor)("t", REFUSED);
  expect(calls).toEqual([["t", true, ["dok-1", "zahtjev-1", 3, null, 5, "d".repeat(64)]]]);
});

it("rejects when the row could not be kept, so that the caller can report it", async () => {
  const withActor: WithActor = async () => {
    throw new Error("database");
  };
  await expect(createRefusedTransitionRecorder(withActor)("t", REFUSED)).rejects.toThrow();
});
