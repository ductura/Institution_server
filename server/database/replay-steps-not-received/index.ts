// OPORAVAK-SLANJA: the segments of one replay record whose commit carried the
// client's statement that earlier steps were not received
// (app.read_replay_steps_not_received, 20261229160000). The database decides
// access with the same viewers and the same submission cut as
// app.read_replay_source (C-23); a refused or missing record has no rows, so
// refusal looks like absence. Rows become camelCase only here, and every row
// is checked before it leaves this folder.
import { isInterruptionCause, isSha256Hex, type ClientInterruption } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

/**
 * One segment with the statement; only the client states it. `interruption`
 * (R-143) is there only when the client also stated what interrupted it.
 */
export type ReplayStepsNotReceivedMark = {
  segmentHash: string;
  statedBy: "client";
  interruption?: ClientInterruption;
};

export type ReplayStepsNotReceivedResult =
  | { status: "found"; marks: readonly ReplayStepsNotReceivedMark[] }
  | { status: "unauthenticated" }
  /** The reason is a closed code for the server's own record, never for the answer. */
  | { status: "unavailable"; reason: string };

/** The statements of one record, bound to one session; the replay route reads it through readReplayPage. */
export type ReplayStepsNotReceivedReader = {
  readStepsNotReceived(documentId: string): Promise<ReplayStepsNotReceivedResult>;
};

type Row = Record<string, unknown>;

const SQL =
  "SELECT segment_hash, stated_by, interruption_cause FROM app.read_replay_steps_not_received($1)";
// OS-2: the same rows for the process summary, logged as the surface named and never as a replay.
const SUMMARY_SQL =
  "SELECT segment_hash, stated_by, interruption_cause FROM app.read_process_summary_steps_not_received($1, $2)";

/** Where the summary is read: its own routes, or the teacher's fast path. */
export type SummarySurface = "process_summary" | "fast_path";

/** ZD401: no open session (DAN-85). Anything else is rethrown. */
function isUnauthenticated(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ZD401");
}

/**
 * The rows of either read, checked: a SHA-256 hash
 * once, stated by the client, with a known cause or NULL. Any other row makes the whole answer
 * unavailable, never a shorter one.
 */
export function stepsNotReceivedResult(rows: readonly Row[]): ReplayStepsNotReceivedResult {
  const marks: ReplayStepsNotReceivedMark[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const hash = row.segment_hash;
    const cause = row.interruption_cause;
    if (
      !isSha256Hex(hash) ||
      seen.has(hash) ||
      row.stated_by !== "client" ||
      (cause !== null && !isInterruptionCause(cause))
    ) {
      return { status: "unavailable", reason: "steps_not_received_malformed" };
    }
    seen.add(hash);
    marks.push({
      segmentHash: hash,
      statedBy: "client",
      ...(cause === null ? {} : { interruption: { cause, statedBy: "client" } }),
    });
  }
  return { status: "found", marks };
}

/** The reader of one session's token; the token is only presented, never a parameter. */
export function createReplayStepsNotReceivedReader(
  withActor: WithActor,
  token: string,
): ReplayStepsNotReceivedReader {
  return stepsNotReceivedReader(withActor, token, SQL, []);
}

/** The same reader for the process summary (20261229180000). */
export function createSummaryStepsNotReceivedReader(
  withActor: WithActor,
  token: string,
  surface: SummarySurface,
): ReplayStepsNotReceivedReader {
  return stepsNotReceivedReader(withActor, token, SUMMARY_SQL, [surface]);
}

function stepsNotReceivedReader(
  withActor: WithActor,
  token: string,
  sql: string,
  rest: readonly string[],
): ReplayStepsNotReceivedReader {
  return {
    async readStepsNotReceived(documentId) {
      let rows: Row[];
      try {
        rows = (
          await withWork(withActor, token, documentId, (tx, { id }) =>
            tx.query<Row>(sql, [id, ...rest]),
          )
        ).rows;
      } catch (error) {
        if (isUnauthenticated(error)) return { status: "unauthenticated" };
        throw error;
      }
      return stepsNotReceivedResult(rows);
    },
  };
}
