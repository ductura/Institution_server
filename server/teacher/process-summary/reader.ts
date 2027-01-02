import {
  canonicalizeJcs,
  decodeStrictUtf8,
  type EvidenceSegment,
  EDIT_STEP_FORMAT_V1,
  EDIT_STEP_FORMAT_V3,
  EDIT_STEP_FORMAT_V4,
  EDIT_STEP_FORMAT_V5,
  REVISION_ZERO_SHA256,
  REVISION_ZERO_V3_SHA256,
  REVISION_ZERO_V4_SHA256,
  REVISION_ZERO_V5_SHA256,
} from "../../domain/index.ts";
import type { InstitutionEvidencePayloadReader } from "../../external/storage/index.ts";
import type { ReplayHead } from "../../database/index.ts";
import type { ReplayRestoresResult } from "../../database/replay-restores/index.ts";
import type { ReadProcessSummary } from "../../http/index.ts";

import { processSummaryDetails, replayActivity, type ProcessSummaryV1 } from "./details.ts";
import { sessionRestores } from "./session-restores.ts";
import { SESSION_WORDS_COUNTER, type SessionWordsCounter } from "./session-words.ts";

type ReadResult = Awaited<ReturnType<NonNullable<ReadProcessSummary>>>;

// Match the replay player’s starts_later marker. A chain can verify and
// have no internal breaks while its first recorded revision is not zero.
const REPLAY_START = new Map<string, string>([
  [EDIT_STEP_FORMAT_V1, REVISION_ZERO_SHA256],
  [EDIT_STEP_FORMAT_V3, REVISION_ZERO_V3_SHA256],
  [EDIT_STEP_FORMAT_V4, REVISION_ZERO_V4_SHA256],
  [EDIT_STEP_FORMAT_V5, REVISION_ZERO_V5_SHA256],
]);

/** Use the exact payload bytes that the actor-bound summary reader verifies. */
export async function readProcessSummaryDetails(
  readSummary: (payloads: InstitutionEvidencePayloadReader) => Promise<ReadResult>,
  payloads: InstitutionEvidencePayloadReader,
  readRestores: () => Promise<ReplayRestoresResult>,
  requested?: { documentId: string; replayHead: ReplayHead },
  sessionWordsCounter: SessionWordsCounter = SESSION_WORDS_COUNTER,
): Promise<ReadResult> {
  // Kept in the order the summary asks for them, which is the chain's: reads
  // that run at once may end in another order.
  const accepted: Uint8Array[] = [];
  let asked = 0;
  const result = await readSummary({
    async readImmutable(locator) {
      const position = asked++;
      const stored = await payloads.readImmutable(locator);
      if (stored.status !== "found") return stored;
      const bytes = new Uint8Array(stored.bytes);
      accepted[position] = bytes;
      return { status: "found", bytes };
    },
  });
  if (result.status !== "ok") return result;

  const segments = accepted.map((bytes) => JSON.parse(decodeStrictUtf8(bytes)!) as EvidenceSegment);
  const summary = JSON.parse(result.body) as ProcessSummaryV1;
  // D-317: outside the summary, one item per session in its order; left
  // out when the process is already counting as much as it may.
  const segmentHash = await chainHead(accepted);
  const first = segments[0];
  const sessionWords = await sessionWordsCounter.count(
    segmentHash,
    segments,
    summary.sessions.items,
  );
  // VR-2b: read on every request and never cached with the words: a restore is
  // recorded after its revision and does not change the head of the chain.
  const marks = await readMarks(readRestores);
  const hashes = marks === null ? [] : await Promise.all(accepted.map(hashOf));
  return {
    status: "ok",
    body: canonicalizeJcs({
      ...processSummaryDetails(summary, segments),
      // A teacher working by a label cannot open the replay. Never confirm
      // a guessed head under that label, or expose a different cut.
      ...(requested &&
      first?.documentId === requested.documentId &&
      first.sequenceFrom === 1 &&
      first.initialDocumentHash === REPLAY_START.get(first.captureContext.transactionFormat) &&
      requested.replayHead.segmentHash === segmentHash &&
      requested.replayHead.segmentCount === segments.length &&
      summary.recordState === "complete"
        ? {
            replayActivity: {
              segmentHash,
              segmentCount: segments.length,
              sessions: replayActivity(segments, summary.sessions.breakAboveMinutes),
            },
          }
        : {}),
      ...(sessionWords === undefined ? {} : { sessionWords }),
      sessionRestores:
        marks === null ? null : sessionRestores(segments, hashes, marks, summary.sessions.items),
    }),
  };
}

/** The hash of the last verified segment, which names the whole chain; "" for none. */
async function chainHead(accepted: readonly Uint8Array[]): Promise<string> {
  const last = accepted.at(-1);
  return last ? hashOf(last) : "";
}

/** The restores of the record, or null when they could not be read: that is not "no restore". */
async function readMarks(
  readRestores: () => Promise<ReplayRestoresResult>,
): Promise<ReadonlySet<string> | null> {
  try {
    const read = await readRestores();
    return read.status === "found" ? new Set(read.marks.map((mark) => mark.segmentHash)) : null;
  } catch {
    return null;
  }
}

async function hashOf(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
