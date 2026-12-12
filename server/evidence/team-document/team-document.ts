// NF-S-TIM-DOK-SRV-2 (docs/contracts/work-team-v1.md, "Zajednički dokument"):
// the record of a team's shared document. The team writes one evidence chain
// (the own work of the member who opened it first); every accepted segment
// names the member whose session sent it (evidence.segment_author, rule 8).
// This file only assembles and checks what the database returns: it ranks,
// compares and counts no member, and who sent a change is its place and its
// source, never a claim of authorship (rule 1), so the notice is always there.

/** The notice of every record and every contribution of a team (P-B, rule 1). */
export const TEAM_DOCUMENT_NOTICE = "not_authorship_evidence" as const;

/**
 * One row of app.team_document_record: one accepted segment of the team's
 * chain, or, for a document opened without a segment yet, one row with no
 * revision.
 */
export type TeamDocumentRow = {
  readonly documentId: string;
  readonly revision: number | string | null;
  readonly authorId: string | null;
  readonly givenName: string | null;
  readonly familyName: string | null;
  readonly acceptedMinute: Date | null;
};

export type TeamDocumentChange = {
  revision: number;
  author: { givenName: string; familyName: string };
  acceptedAt: string;
};

export type TeamDocumentRecord =
  | { state: "disabled" | "none" }
  | {
      state: "ready";
      documentId: string;
      changes: TeamDocumentChange[];
      notice: typeof TEAM_DOCUMENT_NOTICE;
    };

/** The minute of a time, as the rest of the record route writes it. */
function minuteOf(at: Date): string | null {
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) return null;
  if (at.getUTCSeconds() !== 0 || at.getUTCMilliseconds() !== 0) return null;
  return at.toISOString();
}

/**
 * The record of a team's document from the rows of app.team_document_record.
 * No row is `none` (no member has opened the document yet); the one row of a
 * document opened without a segment is `ready` with no change, so its id is
 * there before the first change. Otherwise the rows must be
 * one document and the revisions 1 … N of its one chain, each exactly once,
 * each with a named author and a minute; anything else throws, and the route
 * answers 503: a record with a gap, a second document or an author without a
 * name is never shown as if it were whole.
 */
export function teamDocumentRecord(rows: readonly TeamDocumentRow[]): TeamDocumentRecord {
  if (rows.length === 0) return { state: "none" };
  const documentId = rows[0]!.documentId;
  if (rows.length === 1 && rows[0]!.revision === null) {
    return { state: "ready", documentId, changes: [], notice: TEAM_DOCUMENT_NOTICE };
  }
  const ordered = rows
    .map((row) => ({ row, revision: Number(row.revision) }))
    .sort((a, b) => a.revision - b.revision);
  const changes: TeamDocumentChange[] = [];
  for (const [index, { row, revision }] of ordered.entries()) {
    if (row.documentId !== documentId) throw new Error("team document record of two documents");
    if (row.revision === null || !Number.isSafeInteger(revision) || revision !== index + 1) {
      throw new Error("team document record is not one chain");
    }
    if (row.givenName === null || row.familyName === null) {
      throw new Error("team document change without a named author");
    }
    const acceptedAt = row.acceptedMinute === null ? null : minuteOf(row.acceptedMinute);
    if (acceptedAt === null) throw new Error("team document change without a minute");
    changes.push({
      revision,
      author: { givenName: row.givenName, familyName: row.familyName },
      acceptedAt,
    });
  }
  return { state: "ready", documentId, changes, notice: TEAM_DOCUMENT_NOTICE };
}

/** What attribution needs of one segment of a reconstructed chain: its receipt's revision. */
export type ChainRevision = { readonly revision: number };

/**
 * The author of every revision of a reconstructed chain, in chain order: the
 * reconstruction (the same as for any work) gives the exact document from the
 * segments, and this pairs each of its segments with the member the record
 * names for that revision. Null when the two disagree in any way (a revision
 * without an author, an author of a revision the chain does not have, another
 * order): the attribution is then not shown, never guessed.
 */
export function attributeChain(
  chain: readonly ChainRevision[],
  authors: readonly { readonly revision: number; readonly authorId: string }[],
): { revision: number; authorId: string }[] | null {
  if (chain.length !== authors.length) return null;
  const byRevision = new Map<number, string>();
  for (const entry of authors) {
    if (byRevision.has(entry.revision)) return null;
    byRevision.set(entry.revision, entry.authorId);
  }
  const attributed: { revision: number; authorId: string }[] = [];
  for (const [index, segment] of chain.entries()) {
    if (segment.revision !== index + 1) return null;
    const authorId = byRevision.get(segment.revision);
    if (authorId === undefined) return null;
    attributed.push({ revision: segment.revision, authorId });
  }
  return attributed;
}
