// ARH-C1: a teacher's action holds only for the submission the teacher was shown.
// collaboration.hold_shown_submission (migration 20261227350000) checks the relation, takes the
// assignment and the document locks a submission takes, and compares the live submission with
// the shown one. It runs first in the transaction of the action, so a submission that arrives
// later waits for the action to commit. ZD409 is the conflict of the calling port.
// The shown submission is first named by its reference (../work-ref).
import type { ActorTransaction } from "../index.ts";
import { resolveSubmissionRef } from "../work-ref/index.ts";

const HOLD_SQL = "SELECT collaboration.hold_shown_submission($1, $2::uuid)";

/** null: the teacher was shown a work without a submission. undefined: not sent, no check. */
export async function holdShownSubmission(
  tx: ActorTransaction,
  documentId: string,
  shown: string | null | undefined,
): Promise<void> {
  if (shown === undefined) return;
  await tx.query(HOLD_SQL, [documentId, await resolveSubmissionRef(tx, documentId, shown)]);
}
