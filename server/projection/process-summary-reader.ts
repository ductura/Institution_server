import { orderedReads } from "../domain/index.ts";
import {
  bindPayloadReader,
  type InstitutionEvidencePayloadReader,
} from "../application/ports/evidence-reconstruction.ts";
import type { ProcessSummarySource } from "../application/ports/process-summary-source.ts";
import type { ReplayStepsNotReceivedReader } from "../database/replay-steps-not-received/index.ts";
import { isDocumentId } from "../domain/collaboration/index.ts";
import type { EvidenceChainFailureV2 } from "../domain/forensics/evidence-chain-v2.ts";
import { canonicalizeJcs } from "../domain/forensics/jcs.ts";
import {
  projectProcessSummary,
  type ProcessSummaryThresholds,
} from "../domain/projection/process-summary.ts";

/**
 * Reads the process summary of one document for whoever asks (B-13 step 2).
 *
 * The only request input is the document id. The viewer reaches this code
 * only through `source`, which the caller binds to the session; thresholds
 * come from server configuration. So the owner and the teacher of the same
 * stored state get the same bytes: the RFC 8785 JCS text of the summary,
 * which a route returns unchanged (D-80 point 6).
 *
 * Every failure is whole: a missing or unreadable segment, or a chain that
 * does not verify against the head, gives `unavailable` and never a partial
 * summary. `reason` is a fixed code for the server log, with no content and
 * nothing from an adapter; it is not part of what a viewer is shown.
 */

export type ProcessSummaryReaderDeps = {
  /** Already bound to the requesting actor; decides access and lists the record. */
  source: ProcessSummarySource;
  /**
   * Storage of every institution; bound here to the institution the source
   * row names (B-13 step 4), so no request field can choose the domain.
   */
  payloads: InstitutionEvidencePayloadReader;
  /**
   * OS-2: the client's statements that earlier steps were not received, bound
   * to the same actor and logged as the surface that shows the summary.
   */
  stepsNotReceived: ReplayStepsNotReceivedReader;
  /** Faculty configuration (P-01, P-02), never a request field. */
  thresholds: ProcessSummaryThresholds;
};

export type ProcessSummaryUnavailableReason =
  | "source_unavailable"
  | "payload_missing"
  | "payload_unavailable"
  | "steps_not_received_unavailable"
  | "projection_failed"
  | EvidenceChainFailureV2;

export type ProcessSummaryReadResult =
  | { status: "ok"; body: string }
  | { status: "not_found" }
  | { status: "unauthenticated" }
  | { status: "unavailable"; reason: ProcessSummaryUnavailableReason };

const unavailable = (reason: ProcessSummaryUnavailableReason): ProcessSummaryReadResult => ({
  status: "unavailable",
  reason,
});

export async function readProcessSummary(
  deps: ProcessSummaryReaderDeps,
  documentId: string,
): Promise<ProcessSummaryReadResult> {
  // An id that cannot exist is answered like one that does not.
  if (!isDocumentId(documentId)) return { status: "not_found" };

  // An adapter that throws instead of answering is unavailable too: its
  // message never leaves here (QA #450, MANJE 1).
  let source;
  try {
    source = await deps.source.readSource(documentId);
  } catch {
    return unavailable("source_unavailable");
  }
  if (source.status === "not_found") return { status: "not_found" };
  if (source.status === "unauthenticated") return { status: "unauthenticated" };
  if (source.status !== "found") return unavailable("source_unavailable");

  // Read after the record, so a listed segment has its statement; one of a
  // segment committed since is ignored by the projection. A reader that fails
  // fails the summary: it is never shown as a record without a statement. The
  // request's own reference, as the source: each transaction resolves it again.
  let stated;
  try {
    stated = await deps.stepsNotReceived.readStepsNotReceived(documentId);
  } catch {
    return unavailable("steps_not_received_unavailable");
  }
  if (stated.status === "unauthenticated") return { status: "unauthenticated" };
  if (stated.status !== "found") return unavailable("steps_not_received_unavailable");

  const storage = bindPayloadReader(deps.payloads, source.institutionId);
  const payloads: Uint8Array[] = [];
  const { evidencePackageId, segmentHashes } = source;
  const take = orderedReads({
    to: segmentHashes.length,
    read: (index) =>
      storage.readImmutable({ evidencePackageId, segmentHash: segmentHashes[index] as string }),
  });
  for (const index of segmentHashes.keys()) {
    let read;
    try {
      read = await take(index);
    } catch {
      return unavailable("payload_unavailable");
    }
    if (read.status === "not_found") return unavailable("payload_missing");
    if (read.status !== "found") return unavailable("payload_unavailable");
    // Own copy: the bytes checked for the document are the bytes projected.
    payloads.push(new Uint8Array(read.bytes));
  }

  // The chain is checked against the head inside the projection, so bytes a
  // store returned for the wrong hash cannot pass as the record. Thresholds
  // the projection refuses are a configuration fault, answered as a closed
  // outcome rather than thrown (QA #450, MANJE 2).
  try {
    const result = await projectProcessSummary({
      payloads,
      head: source.head,
      thresholds: deps.thresholds,
      stepsNotReceived: stated.marks.map((mark) => mark.segmentHash),
    });
    if (!result.ok) return unavailable(result.reason);
    // The verified segments must be of the document the source found: one that
    // bound another document's package cannot pass (review #450, MANJE 1). The
    // request may hold a label, so the real id comes from the source (ARH-S8c-3e).
    const decoder = new TextDecoder();
    for (const payload of payloads) {
      if (
        (JSON.parse(decoder.decode(payload)) as { documentId?: unknown }).documentId !==
        source.documentId
      ) {
        return unavailable("document_mismatch");
      }
    }
    return { status: "ok", body: canonicalizeJcs(result.summary) };
  } catch {
    return unavailable("projection_failed");
  }
}
