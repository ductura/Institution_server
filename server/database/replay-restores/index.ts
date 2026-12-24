// SRV-VRACANJE-VERZIJE-DNEVNIK: the restores of one replay record
// (app.read_replay_restores, 20261223810000). For each segment of the record
// whose revision evidence.revision_restore records as a restore (INT-21 C,
// app.record_revision_restore), that revision and the earlier revision whose
// text it restored. The database decides access with the same viewers and the
// same submission cut as app.read_replay_source (C-23); a refused or missing
// record has no rows, so refusal looks like absence. Rows become camelCase
// only here, and every row is checked before it leaves this folder.
import { isSha256Hex } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

/** One segment whose revision restored the text of `restoredFromRevision`. */
export type ReplayRestoreMark = {
  segmentHash: string;
  /** The revision the segment committed, always later than `restoredFromRevision`. */
  revision: number;
  restoredFromRevision: number;
};

export type ReplayRestoresResult =
  | { status: "found"; marks: readonly ReplayRestoreMark[] }
  | { status: "unauthenticated" }
  /** The reason is a closed code for the server's own record, never for the answer. */
  | { status: "unavailable"; reason: string };

/** The restores of one record, bound to one session; the replay route reads it through readReplayPage. */
export type ReplayRestoreReader = {
  readRestores(documentId: string): Promise<ReplayRestoresResult>;
};

type Row = Record<string, unknown>;

const COLUMNS =
  "segment_hash, revision::text AS revision, restored_from_revision::text AS restored_from_revision";
const RESTORES_SQL = `SELECT ${COLUMNS} FROM app.read_replay_restores($1)`;
// VR-2b: the same rows for the process summary, logged as the summary and never as a replay.
const SUMMARY_RESTORES_SQL = `SELECT ${COLUMNS} FROM app.read_process_summary_restores($1)`;
const REVISION = /^[1-9][0-9]{0,15}$/;

/** A bigint as the statement casts it: decimal text of a safe integer from 1. */
function revisionOf(value: unknown): number | null {
  if (typeof value !== "string" || !REVISION.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) ? number : null;
}

/** ZD401: no open session (DAN-85). Anything else is rethrown. */
function isUnauthenticated(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ZD401");
}

/**
 * The rows of app.read_replay_restores, checked: a SHA-256 hash once, two
 * revisions, the restored one before the one that restored it (the table's
 * CHECK). Any other row makes the whole answer unavailable, never a shorter one.
 */
export function restoresResult(rows: readonly Row[]): ReplayRestoresResult {
  const marks: ReplayRestoreMark[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const hash = row.segment_hash;
    const revision = revisionOf(row.revision);
    const from = revisionOf(row.restored_from_revision);
    if (
      !isSha256Hex(hash) ||
      seen.has(hash) ||
      revision === null ||
      from === null ||
      from >= revision
    ) {
      return { status: "unavailable", reason: "restores_malformed" };
    }
    seen.add(hash);
    marks.push({ segmentHash: hash, revision, restoredFromRevision: from });
  }
  return { status: "found", marks };
}

/** The restore reader of one session's token; the token is only presented, never a parameter. */
export function createReplayRestoreReader(
  withActor: WithActor,
  token: string,
): ReplayRestoreReader {
  return restoreReader(withActor, token, RESTORES_SQL);
}

/** The same reader for the process summary details (20261227810000). */
export function createSummaryRestoreReader(
  withActor: WithActor,
  token: string,
): ReplayRestoreReader {
  return restoreReader(withActor, token, SUMMARY_RESTORES_SQL);
}

function restoreReader(withActor: WithActor, token: string, sql: string): ReplayRestoreReader {
  return {
    async readRestores(documentId) {
      let rows: Row[];
      try {
        rows = (
          await withWork(withActor, token, documentId, (tx, { id }) => tx.query<Row>(sql, [id]))
        ).rows;
      } catch (error) {
        if (isUnauthenticated(error)) return { status: "unauthenticated" };
        throw error;
      }
      return restoresResult(rows);
    },
  };
}
