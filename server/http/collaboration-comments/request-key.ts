import type { ActorTransaction } from "../../database/index.ts";

/** The two actions of this folder that write one new thread and answer with its id. */
type KeyedAction = "collaboration.comments.create" | "collaboration.placed-comment";

const TAKE =
  "SELECT outcome_id AS id FROM collaboration.take_work_request_key($1, $2, $3::uuid, $4::jsonb)";
const RECORD = "SELECT collaboration.record_work_request_key($1, $2, $3::uuid, $4::uuid)";

/**
 * ARH-S9b: writes the thread once per request key and answers a repeat with the first id.
 * `write` must throw when it does not write: a returned refusal would commit a taken key.
 */
export async function writeOnce<Answer extends { id: string }>(
  tx: ActorTransaction,
  action: KeyedAction,
  input: { documentId: string; requestKey: string },
  write: () => Promise<Answer>,
): Promise<Answer | { id: string }> {
  const { requestKey: sent, ...content } = input;
  const requestKey = sent.toLowerCase();
  const taken = await tx.query(TAKE, [
    action,
    input.documentId,
    requestKey,
    JSON.stringify(content),
  ]);
  const first = taken.rows[0]?.id;
  if (typeof first === "string") return { id: first };
  const answer = await write();
  await tx.query(RECORD, [action, input.documentId, requestKey, answer.id]);
  return answer;
}
