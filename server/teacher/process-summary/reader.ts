import { canonicalizeJcs, decodeStrictUtf8, type EvidenceSegment } from "../../domain/index.ts";
import type { InstitutionEvidencePayloadReader } from "../../external/storage/index.ts";
import type { ReadProcessSummary } from "../../http/index.ts";

import { processSummaryDetails, type ProcessSummaryV1 } from "./details.ts";
import { SESSION_WORDS_COUNTER, type SessionWordsCounter } from "./session-words.ts";

type ReadResult = Awaited<ReturnType<NonNullable<ReadProcessSummary>>>;

/** Use the exact payload bytes that the actor-bound summary reader verifies. */
export async function readProcessSummaryDetails(
  readSummary: (payloads: InstitutionEvidencePayloadReader) => Promise<ReadResult>,
  payloads: InstitutionEvidencePayloadReader,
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
  // D-317: outside the signed summary, one item per session in its order; left
  // out when the process is already counting as much as it may.
  const sessionWords = await sessionWordsCounter.count(
    await chainHead(accepted),
    segments,
    summary.sessions.items,
  );
  return {
    status: "ok",
    body: canonicalizeJcs({
      ...processSummaryDetails(summary, segments),
      ...(sessionWords === undefined ? {} : { sessionWords }),
    }),
  };
}

/** The hash of the last verified segment, which names the whole chain; "" for none. */
async function chainHead(accepted: readonly Uint8Array[]): Promise<string> {
  const last = accepted.at(-1);
  if (!last) return "";
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", last));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
