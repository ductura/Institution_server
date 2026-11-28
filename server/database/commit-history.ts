// F4S-08, F4S-09 (F4-PREGLED-SRV): the reads of the work's own history the
// commit route makes before storage and signing, under the session's RLS
// (withActor of the web role). Only the owner's session reaches them: the
// commit context refuses anyone else first.
import type { WithActor } from "./with-actor.ts";

/**
 * F4S-08, F4S-09: what the commit reads of the work's own history, under the
 * session's RLS. Each read answers null when it cannot tell (nothing kept, a
 * failed read, a row of another form); the caller decides what that means.
 */
export type EvidenceCommitHistory = {
  /** The canonical body of the work's document with this hash, as the commits kept it. */
  documentAt(token: string, documentId: string, contentHash: string): Promise<string | null>;
  /**
   * Whether a revision in (fromRevision, toRevision] of the document was
   * accepted from a segment of a session other than `sessionId`.
   */
  otherSessionBetween(
    token: string,
    query: { documentId: string; fromRevision: number; toRevision: number; sessionId: string },
  ): Promise<boolean | null>;
};

const DOCUMENT_AT_SQL = `SELECT body FROM app.read_replay_checkpoints($1, ARRAY[$2]::text[])
  WHERE content_hash = $2`;
// Under RLS the session sees only its own segments and receipts; the receipt
// payload names the revision its commit wrote.
const OTHER_SESSION_SQL = `SELECT EXISTS (
  SELECT 1 FROM evidence.receipt r
    JOIN evidence.segment g ON g.id = r.segment_id AND g.evidence_package_id = r.evidence_package_id
     AND g.institution_id = r.institution_id
   WHERE g.document_id = $1
     AND ((r.receipt_payload)::jsonb ->> 'revision')::bigint > $2::bigint
     AND ((r.receipt_payload)::jsonb ->> 'revision')::bigint <= $3::bigint
     AND g.session_id <> $4) AS other`;

/** F4S-08, F4S-09: the history reads over the web role's withActor; a fault is null. */
export function createEvidenceCommitHistory(withActor: WithActor): EvidenceCommitHistory {
  return {
    async documentAt(token, documentId, contentHash) {
      try {
        const { rows } = await withActor(token, (tx) =>
          tx.query<{ body?: unknown }>(DOCUMENT_AT_SQL, [documentId, contentHash]),
        );
        const body = rows.length === 1 ? rows[0]?.body : undefined;
        return typeof body === "string" ? body : null;
      } catch {
        return null;
      }
    },
    async otherSessionBetween(token, query) {
      try {
        const { rows } = await withActor(token, (tx) =>
          tx.query<{ other?: unknown }>(OTHER_SESSION_SQL, [
            query.documentId,
            query.fromRevision,
            query.toRevision,
            query.sessionId,
          ]),
        );
        const other = rows.length === 1 ? rows[0]?.other : undefined;
        return typeof other === "boolean" ? other : null;
      } catch {
        return null;
      }
    },
  };
}
