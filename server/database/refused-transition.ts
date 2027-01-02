// R-194: the row of fault a refused transition of the record of origin leaves
// (app.record_refused_transition, 20270102190000). The database compares the
// facts with its own state; nothing here is believed.
import type { EvidenceTransition } from "../domain/index.ts";

import type { WithActor } from "./with-actor.ts";

/** Keeps that a transition was refused as a fault of the record; rejects when it could not. */
export type RefusedTransitionRecorder = (
  token: string,
  refused: EvidenceTransition & { documentId: string; clientTransactionId: string },
) => Promise<void>;

const RECORD_SQL =
  "SELECT app.record_refused_transition($1, $2, $3::bigint, $4, $5::bigint, $6) AS outcome";

export function createRefusedTransitionRecorder(withActor: WithActor): RefusedTransitionRecorder {
  return async (token, refused) => {
    await withActor(token, (tx) =>
      tx.query(RECORD_SQL, [
        refused.documentId,
        refused.clientTransactionId,
        refused.baseRevision,
        refused.predecessorSegmentHash,
        refused.sequenceFrom,
        refused.initialDocumentHash,
      ]),
    );
  };
}
