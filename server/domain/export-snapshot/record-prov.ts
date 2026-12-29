import { createHash, randomUUID } from "node:crypto";
import {
  canonicalizeJcs,
  isSignedEvidenceReceiptV2,
  verifyEvidenceChainLinkV2,
  verifySignedEvidenceReceiptV2,
  verifySignedSubmissionReceiptV2,
  type EvidenceChainPositionV2,
  type EvidenceDomainKey,
  type SubmissionReceiptExpectationV2,
} from "../forensics/index.ts";

// Local experiment only. One authorised, already replayed submission. The pin
// and trust store must come from the caller, independently of the files.
type CheckedCut = {
  expected: SubmissionReceiptExpectationV2;
  keys: readonly EvidenceDomainKey[];
  initialJcs: string;
  artifactJcs: string;
  submission: unknown;
  parts: readonly { segmentJcs: string; receipt: unknown }[];
};

function digest(text: string) {
  if (typeof text !== "string" || canonicalizeJcs(JSON.parse(text)) !== text) return null;
  return createHash("sha256").update(text).digest("hex");
}

async function eventCount(cut: CheckedCut) {
  const submitted = await verifySignedSubmissionReceiptV2(cut.submission, cut.expected, cut.keys);
  if (!submitted.ok || !Array.isArray(cut.parts) || !cut.parts.length) return null;
  const pin = submitted.payload;
  if (pin.evidenceRecord !== "continuous" || digest(cut.artifactJcs) !== pin.artifactSha256)
    return null;
  let previous: EvidenceChainPositionV2 | null = null;
  let receiptId: string | null = null;
  let revision = 0;
  let count = 0;
  let state = digest(cut.initialJcs);
  const receipts = new Set<string>();
  const segments = new Set<string>();
  for (const { segmentJcs, receipt } of cut.parts) {
    if (typeof segmentJcs !== "string" || !isSignedEvidenceReceiptV2(receipt)) return null;
    const link = await verifyEvidenceChainLinkV2(previous, segmentJcs);
    if (!link.ok || link.discontinuity) return null;
    const { segment, sha256, byteLength } = link.verified;
    const checked = await verifySignedEvidenceReceiptV2(
      receipt,
      {
        documentId: pin.documentId,
        evidenceDomainId: pin.evidenceDomainId,
        clientTransactionId: receipt.payload.clientTransactionId,
        revision: receipt.payload.revision,
      },
      cut.keys,
    );
    if (!checked.ok) return null;
    const r = checked.payload;
    // Match the existing single-principal reconstruction. The sender is
    // used only for binding, never as the author of the work.
    if (
      segment.documentId !== pin.documentId ||
      r.evidencePackageId !== pin.evidencePackageId ||
      r.principalId !== pin.principalId ||
      r.revision < revision ||
      r.revision > pin.revision ||
      r.previousReceiptId !== receiptId ||
      receipts.has(r.receiptId) ||
      segments.has(segment.segmentId) ||
      r.segmentHash !== sha256 ||
      r.payloadBytes !== byteLength ||
      r.predecessorSegmentHash !== segment.predecessorSegmentHash ||
      r.sessionId !== segment.sessionId ||
      r.segmentId !== segment.segmentId ||
      r.evidenceProfileId !== segment.evidenceProfileId ||
      r.evidenceSchema !== segment.evidenceSchema ||
      r.sequenceFrom !== segment.sequenceFrom ||
      r.sequenceTo !== segment.sequenceTo ||
      r.eventCount !== segment.events.length ||
      segment.initialDocumentHash !== state
    )
      return null;
    for (const event of segment.events) {
      count++;
      if (event.sequence !== count || event.beforeDocumentHash !== state) return null;
      state = event.afterDocumentHash;
    }
    if (segment.finalDocumentHash !== state) return null;
    previous = link.position;
    receiptId = r.receiptId;
    revision = r.revision;
    receipts.add(receiptId);
    segments.add(segment.segmentId);
  }
  return revision === pin.revision &&
    previous?.segmentHash === pin.evidenceHeadSegmentHash &&
    state === pin.artifactSha256
    ? count
    : null;
}

// Mint an unrelated namespace per projection so combining graphs cannot
// merge two records. Only the checked event count reaches this function.
function graph(count: number) {
  const prefix = { ex: `urn:uuid:${randomUUID()}#` };
  const entity: Record<string, object> = { "ex:stanje0": {}, "ex:potvrda": {} };
  const activity: Record<string, object> = { "ex:izdavanje": {} };
  const used: Record<string, object> = {};
  const wasGeneratedBy: Record<string, object> = {};
  const wasDerivedFrom: Record<string, object> = {};
  let next = 0;
  const relation = () => "_:id" + ++next;
  let state = "ex:stanje0";
  for (let i = 1; i <= count; i++) {
    const change = "ex:promjena" + i;
    const after = "ex:stanje" + i;
    entity[after] = {};
    activity[change] = {};
    used[relation()] = { "prov:activity": change, "prov:entity": state };
    wasGeneratedBy[relation()] = { "prov:entity": after, "prov:activity": change };
    wasDerivedFrom[relation()] = { "prov:generatedEntity": after, "prov:usedEntity": state };
    state = after;
  }
  used[relation()] = { "prov:activity": "ex:izdavanje", "prov:entity": state };
  const wasAssociatedWith = {
    [relation()]: { "prov:activity": "ex:izdavanje", "prov:agent": "ex:izdavatelj" },
  };
  wasGeneratedBy[relation()] = { "prov:entity": "ex:potvrda", "prov:activity": "ex:izdavanje" };
  return canonicalizeJcs({
    prefix,
    bundle: {
      "ex:predaja": {
        prefix,
        agent: { "ex:izdavatelj": {} },
        entity,
        activity,
        used,
        wasGeneratedBy,
        wasDerivedFrom,
        wasAssociatedWith,
      },
    },
  });
}

// The derived graph is not signed and grants no right to export.
export async function recordProv(input: CheckedCut): Promise<string | null> {
  try {
    const count = await eventCount(structuredClone(input));
    return count === null ? null : graph(count);
  } catch {
    return null;
  }
}
