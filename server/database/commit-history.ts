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
  /** Immutable M8 confirmation at exactly the revision the event extends. */
  confirmedImport?(
    token: string,
    documentId: string,
    importId: string,
    manifest: string,
    base: number,
  ): Promise<{ previewNodeIds: string[]; contentSha256: string } | null | "unavailable">;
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
    async confirmedImport(token, documentId, importId, manifest, base) {
      try {
        const { rows } = await withActor(token, (tx) =>
          tx.query<{ previewNodeIds: string[]; contentSha256: string }>(
            `SELECT preview_node_ids AS "previewNodeIds", content_sha256 AS "contentSha256" FROM collaboration.confirmed_import_nodes($1::text,$2::uuid,$3::text,$4::bigint)`,
            [documentId, importId, manifest, base],
          ),
        );
        const row = rows[0];
        if (!rows.length) return null;
        if (
          rows.length !== 1 ||
          !row ||
          !Array.isArray(row.previewNodeIds) ||
          !row.previewNodeIds.every((id) => typeof id === "string") ||
          typeof row.contentSha256 !== "string"
        )
          return "unavailable";
        return { previewNodeIds: row.previewNodeIds, contentSha256: row.contentSha256 };
      } catch {
        return "unavailable";
      }
    },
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
