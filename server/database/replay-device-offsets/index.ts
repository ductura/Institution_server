// R-169: the segments of one replay record whose commit carried the UTC offset
// of the device (app.read_replay_device_offsets, 20261231050000). The database
// decides access with the same viewers and the same submission cut as
// app.read_replay_source (C-23); a refused or missing record has no rows, so
// refusal looks like absence. Rows become camelCase only here, and every row
// is checked before it leaves this folder.
import { isSha256Hex } from "../../domain/index.ts";
import type { WithActor } from "../index.ts";
import { withWork } from "../work-ref/index.ts";

/** One segment with the offset, in minutes east of UTC; only the client states it. */
export type ReplayDeviceOffsetMark = {
  segmentHash: string;
  utcOffsetMinutes: number;
  statedBy: "client";
};

export type ReplayDeviceOffsetsResult =
  | { status: "found"; marks: readonly ReplayDeviceOffsetMark[] }
  | { status: "unauthenticated" }
  /** The reason is a closed code for the server's own record, never for the answer. */
  | { status: "unavailable"; reason: string };

/** The offsets of one record, bound to one session; the replay route reads it through readReplayPage. */
export type ReplayDeviceOffsetReader = {
  readDeviceOffsets(documentId: string): Promise<ReplayDeviceOffsetsResult>;
};

type Row = Record<string, unknown>;

const SQL =
  "SELECT segment_hash, utc_offset_minutes, stated_by FROM app.read_replay_device_offsets($1)";

/** ZD401: no open session (DAN-85). Anything else is rethrown. */
function isUnauthenticated(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === "ZD401");
}

/** The rows, checked. Any other row makes the whole answer unavailable, never a shorter one. */
export function deviceOffsetsResult(rows: readonly Row[]): ReplayDeviceOffsetsResult {
  const marks: ReplayDeviceOffsetMark[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const hash = row.segment_hash;
    const offset = row.utc_offset_minutes;
    if (
      !isSha256Hex(hash) ||
      seen.has(hash) ||
      row.stated_by !== "client" ||
      typeof offset !== "number" ||
      !Number.isInteger(offset) ||
      offset < -720 ||
      offset > 840 ||
      offset % 15 !== 0
    ) {
      return { status: "unavailable", reason: "device_offsets_malformed" };
    }
    seen.add(hash);
    marks.push({ segmentHash: hash, utcOffsetMinutes: offset, statedBy: "client" });
  }
  return { status: "found", marks };
}

/** The reader of one session's token; the token is only presented, never a parameter. */
export function createReplayDeviceOffsetReader(
  withActor: WithActor,
  token: string,
): ReplayDeviceOffsetReader {
  return {
    async readDeviceOffsets(documentId) {
      let rows: Row[];
      try {
        rows = (
          await withWork(withActor, token, documentId, (tx, { id }) => tx.query<Row>(SQL, [id]))
        ).rows;
      } catch (error) {
        if (isUnauthenticated(error)) return { status: "unauthenticated" };
        throw error;
      }
      return deviceOffsetsResult(rows);
    },
  };
}
