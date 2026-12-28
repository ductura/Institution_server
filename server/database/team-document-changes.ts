// IP-6: the changes of a team's shared document after a revision, bound to one
// session. app.team_document_changes_since answers a present member only, from
// one snapshot: access, the submission cut, the head, the changes and their
// authors belong to the same moment. The author is the member whose session
// sent the change (evidence.segment_author), never a field of the segment.
// The whole list is checked before it leaves this folder: a list with a gap or
// with a change without a named author is no list.
import { isInstitutionId, isSha256Hex } from "../domain/index.ts";

import type { WithActor } from "./with-actor.ts";
import { withWork } from "./work-ref/index.ts";

/** One accepted change, before its segment is read from storage. */
export type TeamDocumentStoredChange = {
  readonly revision: number;
  readonly segmentHash: string;
  readonly payloadBytes: number;
  readonly author: { readonly givenName: string; readonly familyName: string };
};

export type TeamDocumentChangesResult =
  | {
      status: "found";
      institutionId: string;
      evidencePackageId: string;
      /** The real id of the work, which its segments name. It never leaves the server. */
      documentId: string;
      headRevision: number;
      headSegmentHash: string | null;
      /** The change of the revision asked from; null from the beginning. */
      baseSegmentHash: string | null;
      changes: readonly TeamDocumentStoredChange[];
    }
  /** `ahead`: the revision asked from is after the last one. */
  | { status: "not_found" | "ahead" | "unauthenticated" }
  /** The reason is a closed code for the server's own record, never for the answer. */
  | { status: "unavailable"; reason: "changes_unavailable" | "changes_malformed" };

export type TeamDocumentChangesReader = {
  /** At most `limit` (1 to 256) changes after `fromRevision`, in the order of the record. */
  readChanges(
    documentId: string,
    fromRevision: number,
    limit: number,
  ): Promise<TeamDocumentChangesResult>;
};

const CHANGES_SQL =
  "SELECT outcome, institution_id, evidence_package_id, head_revision, head_segment_hash, base_segment_hash, revision, segment_hash, payload_bytes, given_name, family_name FROM app.team_document_changes_since($1, $2::bigint, $3::integer) ORDER BY revision";
const PACKAGE_ID = /^[a-z0-9][a-z0-9_-]{0,127}$/;
const DIGITS = /^(?:0|[1-9][0-9]{0,15})$/;

type Row = Record<string, unknown>;

/** ZD401: no open session (DAN-85). Anything else is rethrown. */
function isUnauthenticated(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ZD401");
}

/** A bigint arrives as text from one driver and as a number from the other. */
function countOf(value: unknown): number | null {
  const count =
    typeof value === "string" && DIGITS.test(value)
      ? Number(value)
      : typeof value === "number"
        ? value
        : Number.NaN;
  return Number.isSafeInteger(count) && count >= 0 ? count : null;
}

const isName = (value: unknown): value is string => typeof value === "string" && value !== "";

function changeOf(row: Row): TeamDocumentStoredChange | null {
  const revision = countOf(row.revision);
  const payloadBytes = countOf(row.payload_bytes);
  const { segment_hash: segmentHash, given_name: givenName, family_name: familyName } = row;
  if (revision === null || payloadBytes === null || payloadBytes === 0) return null;
  if (!isSha256Hex(segmentHash) || !isName(givenName) || !isName(familyName)) return null;
  return { revision, segmentHash, payloadBytes, author: { givenName, familyName } };
}

/** The rows of app.team_document_changes_since, checked before they leave this folder. */
export function teamDocumentChangesResult(
  rows: readonly Row[],
  asked: { readonly documentId: string; readonly fromRevision: number; readonly limit: number },
): TeamDocumentChangesResult {
  const malformed = { status: "unavailable", reason: "changes_malformed" } as const;
  const first = rows[0];
  if (first === undefined) return malformed;
  if (first.outcome !== "found") {
    if (rows.length !== 1) return malformed;
    if (first.outcome === "not_found" || first.outcome === "ahead") {
      return { status: first.outcome };
    }
    if (first.outcome === "unavailable") {
      return { status: "unavailable", reason: "changes_unavailable" };
    }
    return malformed;
  }

  const { institution_id: institutionId, evidence_package_id: packageId } = first;
  const { head_segment_hash: headHash, base_segment_hash: baseHash } = first;
  const head = countOf(first.head_revision);
  const { fromRevision: from, limit } = asked;
  if (
    !isInstitutionId(institutionId) ||
    typeof packageId !== "string" ||
    !PACKAGE_ID.test(packageId) ||
    head === null ||
    head < from ||
    // A document without a change has no head segment, and only it has none.
    (head === 0 ? headHash !== null : !isSha256Hex(headHash)) ||
    (from === 0 ? baseHash !== null : !isSha256Hex(baseHash)) ||
    (from === head && baseHash !== headHash)
  ) {
    return malformed;
  }

  const changes: TeamDocumentStoredChange[] = [];
  if (from === head) {
    if (rows.length !== 1 || first.revision !== null) return malformed;
  } else {
    if (rows.length !== Math.min(limit, head - from)) return malformed;
    for (const [index, row] of rows.entries()) {
      const same =
        row.outcome === "found" &&
        row.institution_id === institutionId &&
        row.evidence_package_id === packageId &&
        countOf(row.head_revision) === head &&
        row.head_segment_hash === headHash &&
        row.base_segment_hash === baseHash;
      const change = same ? changeOf(row) : null;
      if (change === null || change.revision !== from + index + 1) return malformed;
      changes.push(change);
    }
    const last = changes.at(-1);
    if (last?.revision === head && last.segmentHash !== headHash) return malformed;
  }
  return {
    status: "found",
    institutionId,
    evidencePackageId: packageId,
    documentId: asked.documentId,
    headRevision: head,
    headSegmentHash: headHash as string | null,
    baseSegmentHash: baseHash as string | null,
    changes,
  };
}

/** The changes of a shared document, read with the session of `token`. */
export function sessionTeamDocumentChanges(
  withActor: WithActor,
  token: string | null | undefined,
): TeamDocumentChangesReader {
  return {
    async readChanges(documentId, fromRevision, limit) {
      try {
        return await withWork(withActor, token, documentId, async (tx, work) => {
          // The segments name the work, so who knows it only by its label reads none.
          if (work.shownId !== work.id) return { status: "not_found" };
          return teamDocumentChangesResult(
            (await tx.query<Row>(CHANGES_SQL, [work.id, fromRevision, limit])).rows,
            { documentId: work.id, fromRevision, limit },
          );
        });
      } catch (error) {
        if (isUnauthenticated(error)) return { status: "unauthenticated" };
        throw error;
      }
    },
  };
}
