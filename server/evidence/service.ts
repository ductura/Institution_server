// The commit preparation of POST /api/v1/evidence/commit (DAN-815, VS-1
// narrow cut, step 3, part b2). Port of Ductus
// src/server/evidence/evidence-commit-request.ts at d52a92c3 (B-8 step 4d,
// BACKEND 4.13 t. 3.1 to 3.5), without a change of logic. Nothing the client
// says about the segment is taken on trust: the descriptor, the segment hash
// and its size come from the received bytes, and the package, institution
// and profile from the database's context for the document. Each step runs
// only after the one before it passed.
import type {
  EvidenceAiTransferLink,
  EvidenceCommitOutcome,
  EvidenceCommitSigning,
  EvidenceCommitHistory,
  EvidenceCommitter,
  EvidenceRevisionResolution,
  RefusedTransitionRecorder,
} from "../database/index.ts";
import {
  canonicalizeJcs,
  type ClientInterruption,
  digestCanonicalDocumentV2,
  EVIDENCE_SEGMENT_SCHEMA_V4,
  type EvidenceStepReplayerV2,
  type JcsJsonValue,
  replayEvidenceSegmentsV2,
  type EvidenceSegment,
  type EvidenceSegmentDescriptorV2,
  evidenceTransactionFormatOfWork,
  exceedsEvidenceSegmentLimit,
  hasUnwrittenSourceField,
  holdsOnlyWrittenSources,
  isClientInterruption,
  isEvidenceSegmentDescriptorV2,
  isPlainObject,
  isReceiptClientTransactionId,
  MAX_DOCUMENT_SNAPSHOT_BYTES,
  refusedEvidenceTransition,
  REVISION_ZERO_JCS,
  REVISION_ZERO_V2_JCS,
  REVISION_ZERO_V3_JCS,
  REVISION_ZERO_V4_JCS,
  REVISION_ZERO_V5_JCS,
  sheetRevisionZeroDocument,
  SLIDES_REVISION_ZERO_JCS,
  SOURCE_TYPES_NOT_WRITTEN,
  verifyCanonicalEvidencePayloadV2,
  verifyVersionedDocumentSnapshot,
} from "../domain/index.ts";
import type { EvidencePayloadLocator, EvidencePayloadStore } from "../external/storage/index.ts";

import { workKindOfContext } from "./ingest/index.ts";
import { replayWithinBudget, replayWithinWork, type ReplayBudget } from "./replay-turns/index.ts";
import { sheetStepReplayer, verifySheetCommit } from "./sheet/index.ts";
import { slidesStepReplayer, verifySlidesCommit } from "./slides/index.ts";

import { studioLinksOf } from "./studio-links.ts";

/** Whether a `sourceSet` step sets a source of a type or with a field not written yet; the steps are not parsed here. */
function setsUnwrittenSource(events: EvidenceSegment["events"]): boolean {
  return events.some(
    ({ steps }) =>
      Array.isArray(steps) &&
      steps.some((step) => {
        if (!isPlainObject(step) || step.stepType !== "sourceSet") return false;
        const { source } = step;
        return (
          isPlainObject(source) &&
          (SOURCE_TYPES_NOT_WRITTEN.some((t) => t === source.type) ||
            hasUnwrittenSourceField(source))
        );
      }),
  );
}

export type EvidenceCommitRequest = {
  documentId: string;
  clientTransactionId: string;
  baseRevision: number;
  /** Exact JCS bytes of one segment v2, as received. */
  segment: Uint8Array;
  /** Exact JCS bytes of the document after the segment's last event, as received. */
  document: Uint8Array;
  /**
   * F4-EDI-R05-SRV (B3): the commit keeps the local text, written on
   * conflictBaseRevision, over a conflict; absent or null when it resolves none.
   */
  resolution?: EvidenceRevisionResolution | null;
  /**
   * OPORAVAK-SLANJA: the client states that earlier steps from its device were
   * not received before this commit (docs/contracts/steps-not-received-v1.md);
   * absent when it states nothing.
   */
  stepsNotReceived?: true;
  /** R-143: what the client says interrupted it; only with stepsNotReceived, absent is unknown. */
  interruption?: ClientInterruption;
};

export type EvidenceCommitRequestOutcome =
  | EvidenceCommitOutcome
  | { status: "unauthenticated" | "document_mismatch" }
  | {
      status: "unavailable";
      stage: "context" | "storage" | "repository";
      code:
        | "context_failed"
        | "context_malformed"
        | "storage_unavailable"
        | "storage_conflict"
        | "storage_refused"
        | "prepare_failed";
    };

export type EvidenceCommitDependencies = {
  committer: EvidenceCommitter;
  payloads: EvidencePayloadStore & EvidencePayloadLocator;
  /** Absent: the history checks of F4S-08 and F4S-09 are not made (unit tests of other steps). */
  history?: EvidenceCommitHistory;
  /** R-194: keeps an impossible transition as a fault of the record; absent keeps none (unit tests). */
  recordRefusedTransition?: RefusedTransitionRecorder;
  /** R-194: told of a row of fault that could not be kept; the answer stays the refusal. */
  onUnrecorded?: (error: unknown) => void;
  /**
   * F4S-08: the replayer of a text work's version (`http` hands over the
   * storage's own); null for a version without one, whose steps are not checked here.
   */
  textReplayerOf?: (documentSchemaVersion: number) => EvidenceStepReplayerV2<unknown> | null;
  /** The server's clock in ms (F4S-07); absent is Date.now. */
  now?: () => number;
  /** F4S-V4-REPLAY: the bound of the step check (tests pass their own); absent is the default. */
  stepCheckBudget?: CommitStepCheckBudget;
  /** The work limit of a segment with a Studio import; absent is `studioStepCheckWorkLimit`. */
  studioWorkLimit?: number;
  /**
   * ED-D-AITRANSFER-SRV: true only for evidence.commit-four.post, which accepts
   * a v4 segment (AI transfer or verified Studio import). Absent or false refuses every v4 segment
   * before storage, as evidence.commit.post always has.
   */
  acceptV4?: boolean;
  /**
   * PASTE-IZVOR-SRV: true only for evidence.commit-paste.post, which with
   * acceptV4 also accepts the source of a paste (docs/contracts/paste-source-v1.md):
   * a `pasteOrigin` of kind `ductura-document` and a `pasteExternal`. Absent
   * or false refuses both, as evidence.commit-four.post always has.
   */
  acceptPasteSource?: boolean;
};

/** A bound of the step check: a limit in milliseconds and the clock it is read on. */
export type CommitStepCheckBudget = ReplayBudget;

/** The service `http` commits through; it never throws. */
export type EvidenceService = {
  commit(
    token: string,
    request: EvidenceCommitRequest,
    signing?: EvidenceCommitSigning,
  ): Promise<EvidenceCommitRequestOutcome>;
};

const MAX_BASE_REVISION = Number.MAX_SAFE_INTEGER - 1;

/**
 * F4S-07: how far past the server's clock a segment may say it was observed.
 * The times come from the client, so this is an upper bound, not a proof.
 */
export const MAX_OBSERVED_AHEAD_MS = 120_000;

/**
 * F4S-V4-REPLAY: how long the commit may spend applying one segment's steps
 * to the current document. The replay gives other requests a turn while it
 * works (`replay-turns`), and for a text work also inside an event; past this
 * bound the check is not made, as when the document cannot be read (D-11),
 * so a long segment never holds the process and is never refused for it.
 */
export const COMMIT_STEP_CHECK_BUDGET_MS = 2_000;

/**
 * The most work the step check of a segment with a Studio import may count
 * (`edit-steps-work.ts`). Such a segment is stored only over checked steps, so
 * its check is not bound in time. A v5 event may be read twice, so v5 may count
 * twice as much.
 */
export function studioStepCheckWorkLimit(documentSchemaVersion: number): number {
  return documentSchemaVersion < 5 ? 30_000_000_000 : 60_000_000_000;
}

const DEFAULT_STEP_CHECK_BUDGET: CommitStepCheckBudget = {
  limitMs: COMMIT_STEP_CHECK_BUDGET_MS,
  now: () => performance.now(),
};

/**
 * F4S-08: the segment's own steps applied to the document of the current
 * revision. `refused` only when that document was read whole and hashes to
 * the state the commit continues, and the steps then fail or end in another
 * document: a fault of the segment. A document that cannot be read or does
 * not hash to that state is the store's, never the client's, so the check is
 * not made and the submission's reconstruction stays the guard (D-11); the
 * same when the check runs past its bound (F4S-V4-REPLAY).
 *
 * `workLimit` instead of a bound in time: the check is made to its end, and a
 * segment that counts more work is `refused`. The count is the replayer's and
 * depends only on the segment and the document, never on the machine.
 */
async function stepsReplayOnCurrent<TDocument>(
  body: string,
  currentHash: string,
  segment: EvidenceSegment,
  replayer: EvidenceStepReplayerV2<TDocument>,
  bound: { budget: CommitStepCheckBudget } | { workLimit: number },
): Promise<"ok" | "refused" | "not_checked"> {
  let start: JcsJsonValue;
  try {
    start = JSON.parse(body) as JcsJsonValue;
    const loaded = await digestCanonicalDocumentV2(replayer.toCanonical(replayer.load(start)));
    if (loaded.sha256 !== currentHash) return "not_checked";
  } catch {
    return "not_checked";
  }
  const bounded =
    "budget" in bound
      ? replayWithinBudget(replayer, bound.budget)
      : replayWithinWork(replayer, bound.workLimit);
  const replay = await replayEvidenceSegmentsV2(start, [segment], bounded.replayer);
  if (bounded.exceeded()) return "budget" in bound ? "not_checked" : "refused";
  return replay.ok && replay.documentSha256 === segment.finalDocumentHash ? "ok" : "refused";
}

/**
 * F4S-V4-REPLAY: revision 0 of a work of this kind and version, the document
 * its first commit continues. It is fixed, so the first commit is checked
 * without a kept checkpoint; it counts only when it hashes to the state.
 */
function revisionZeroOf(kind: "text" | "slides" | "spreadsheet", version: number): string | null {
  if (kind === "slides") return SLIDES_REVISION_ZERO_JCS;
  if (kind === "spreadsheet") return canonicalizeJcs(sheetRevisionZeroDocument());
  if (version === 1) return REVISION_ZERO_JCS;
  if (version === 2) return REVISION_ZERO_V2_JCS;
  if (version === 3) return REVISION_ZERO_V3_JCS;
  // KR-V4-SRV: a work opened at the v4 revision 0 is checked from it too.
  if (version === 4) return REVISION_ZERO_V4_JCS;
  // ED-OGL-POPISI-SRV-2: and a work at the v5 revision 0 from that one.
  if (version === 5) return REVISION_ZERO_V5_JCS;
  return null;
}

/**
 * F4-EDI-R05-SRV (B3): null, or exactly {kind: "keep_local",
 * conflictBaseRevision: M} with M an integer, 0 <= M < baseRevision. M equal
 * to baseRevision would be the revision the commit is written on, so no
 * conflict was resolved; that is refused as invalid like any other value.
 */
export function isRevisionResolution(
  value: unknown,
  baseRevision: number,
): value is EvidenceRevisionResolution | null {
  if (value === null) return true;
  if (typeof value !== "object" || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 2 || !keys.includes("kind") || !keys.includes("conflictBaseRevision")) {
    return false;
  }
  const { kind, conflictBaseRevision } = value as Record<string, unknown>;
  return (
    kind === "keep_local" &&
    Number.isSafeInteger(conflictBaseRevision) &&
    (conflictBaseRevision as number) >= 0 &&
    (conflictBaseRevision as number) < baseRevision
  );
}

/**
 * SRV-1809: the AI transfer records a segment's events name, in event order,
 * for the 10-argument acceptance: an array for v4 (empty when it names none),
 * null for v2 and v3. A record named twice stays twice, so the database, which
 * checks each against its record, refuses the segment rather than this hiding it.
 */
export function aiTransferLinksOf(segment: EvidenceSegment): EvidenceAiTransferLink[] | null {
  if (segment.evidenceSchema !== EVIDENCE_SEGMENT_SCHEMA_V4) return null;
  return segment.events.flatMap((event) =>
    event.source === "ai-transfer"
      ? [{ aiTransferId: event.aiTransferId, aiTransferSha256: event.aiTransferSha256 }]
      : [],
  );
}

/**
 * Whether every v4 feature of the segment is one the path opens: an AI
 * transfer and an explicit Studio import (checked by studioLinksOf) on both v4
 * paths; on evidence.commit-paste.post also the source of a paste
 * (PASTE-IZVOR-SRV), a Ductura document or the outside. An import, an AI
 * response or notebook item as a paste origin stay refused everywhere: they
 * have no binding check or verdict at acceptance yet.
 */
function isOpenV4(segment: EvidenceSegment, pasteSource: boolean): boolean {
  return segment.events.every((event) => {
    const origin = Object.hasOwn(event, "pasteOrigin");
    const external = Object.hasOwn(event, "pasteExternal");
    if (event.source !== "paste") return !origin && !external;
    if (external) return pasteSource;
    if (!origin) return true;
    const value = (event as { pasteOrigin?: { kind?: unknown } }).pasteOrigin;
    return pasteSource && value?.kind === "ductura-document";
  });
}

async function prepareAndCommit(
  deps: EvidenceCommitDependencies,
  token: string,
  request: EvidenceCommitRequest,
  signing: EvidenceCommitSigning,
): Promise<EvidenceCommitRequestOutcome> {
  // t. 3.1: the form and the size limits, before any state is read.
  const { documentId, clientTransactionId, baseRevision, segment, document } = request;
  const resolution = request.resolution ?? null;
  const interruptionCause = request.interruption?.cause;
  if (
    typeof documentId !== "string" ||
    !isReceiptClientTransactionId(clientTransactionId) ||
    !Number.isSafeInteger(baseRevision) ||
    baseRevision < 0 ||
    baseRevision > MAX_BASE_REVISION ||
    !(segment instanceof Uint8Array) ||
    !(document instanceof Uint8Array) ||
    !isRevisionResolution(resolution, baseRevision) ||
    (request.stepsNotReceived !== undefined && request.stepsNotReceived !== true) ||
    (request.interruption !== undefined &&
      !(request.stepsNotReceived === true && isClientInterruption(request.interruption)))
  ) {
    return { status: "invalid" };
  }
  if (
    exceedsEvidenceSegmentLimit(segment.byteLength) ||
    document.byteLength > MAX_DOCUMENT_SNAPSHOT_BYTES
  ) {
    return { status: "too_large" };
  }

  // t. 3.2: the context before any expensive work.
  const resolved = await deps.committer.readContext(token, documentId, clientTransactionId);
  if (resolved.status !== "ok") return resolved;
  const context = resolved.context;

  // t. 3.3: the segment, byte for byte, of this document and this package's profile.
  const verified = await verifyCanonicalEvidencePayloadV2(segment);
  if (!verified.ok) return { status: verified.reason };
  const s = verified.segment;
  if (s.documentId !== documentId || s.evidenceProfileId !== context.evidenceProfileId) {
    return { status: "invalid" };
  }
  if (verified.byteLength > context.maxPayloadBytes) return { status: "too_large" };
  // OPORAVAK-SLANJA: text kept after steps that were not received has no known
  // source, so every change of such a segment says exactly that.
  const stepsNotReceived = request.stepsNotReceived === true;
  if (stepsNotReceived && !s.events.every((event) => event.source === "unattributed")) {
    return { status: "invalid" };
  }
  // SRV-V13-EVIDENCE-SLAJD: the kind of the work decides the validator. A
  // slides work is judged by the slides validator and step format; a text work
  // takes the checks below, unchanged.
  const kind = workKindOfContext(context);
  if (kind === null) return { status: "invalid" };
  let snapshotText: string;
  if (kind === "slides") {
    const verdict = verifySlidesCommit({
      transactionFormat: s.captureContext.transactionFormat,
      document,
      finalDocumentHash: s.finalDocumentHash,
    });
    if (verdict.status !== "ok") return { status: verdict.status };
    snapshotText = verdict.text;
  } else if (kind === "spreadsheet") {
    // SRV-V14-SHEET-EVIDENCE: the same, by the spreadsheet validator and step format.
    const verdict = verifySheetCommit({
      transactionFormat: s.captureContext.transactionFormat,
      document,
      finalDocumentHash: s.finalDocumentHash,
    });
    if (verdict.status !== "ok") return { status: verdict.status };
    snapshotText = verdict.text;
  } else {
    // SRV-7F, SRV-10E (contract v3 §5 t. 7, §7; v4 §9 t. 9): the step format is
    // the work's, judged against its revision 0: ductus-edit-steps-v1 on a v1 or
    // v2 work, -v3 only on a v3 work, -v4 only on a v4 work and -v5 only on a v5
    // work (ED-OGL-POPISI-SRV-2); none takes another.
    const stepFormat = evidenceTransactionFormatOfWork(context.documentSchemaVersion);
    if (stepFormat === null || s.captureContext.transactionFormat !== stepFormat) {
      return { status: "invalid" };
    }

    // t. 3.4: the snapshot is the document the segment ends in, of schema 1 to
    // 5, and of the work's own version (SRV-7F, SRV-10E): refused here, before
    // storage, as the database would refuse it at the end (document v2 §7 t. 4).
    const snapshot = await verifyVersionedDocumentSnapshot(document);
    if (!snapshot.ok) return { status: snapshot.reason };
    if (snapshot.document.schemaVersion !== context.documentSchemaVersion) {
      return { status: "invalid" };
    }
    if (snapshot.sha256 !== s.finalDocumentHash) return { status: "document_mismatch" };
    // ED-FAK-04-SRV: a source type the web does not read yet stays out of the work, and out of
    // its record too: a step that sets such a source and a later one that removes it.
    if (!holdsOnlyWrittenSources(snapshot.document) || setsUnwrittenSource(s.events)) {
      return { status: "invalid" };
    }
    snapshotText = snapshot.text;
  }

  const descriptor: EvidenceSegmentDescriptorV2 = {
    evidencePackageId: context.evidencePackageId,
    documentId: s.documentId,
    sessionId: s.sessionId,
    segmentId: s.segmentId,
    evidenceSchema: s.evidenceSchema,
    canonicalization: s.canonicalization,
    hashAlgorithm: s.hashAlgorithm,
    evidenceProfileId: s.evidenceProfileId,
    sequenceFrom: s.sequenceFrom,
    sequenceTo: s.sequenceTo,
    eventCount: s.events.length,
    observedStartedAt: s.observedStartedAt,
    observedEndedAt: s.observedEndedAt,
    segmentHash: verified.sha256,
    predecessorSegmentHash: s.predecessorSegmentHash,
    payloadBytes: verified.byteLength,
  };
  if (!isEvidenceSegmentDescriptorV2(descriptor)) return { status: "invalid" };
  // ED-D-AITRANSFER-SRV (contract evidence-segment-v4, binding rules): v4 is
  // open where acceptV4 is set (both v4 paths), for AI transfer, whose
  // link the commit RPC checks against its record (20261220490000), and for an
  // explicit Studio import, which needs both a replayable event and an
  // immutable owner receipt (studioLinksOf). A generic import and an import or
  // AI origin of a paste stay refused before storage.
  // PASTE-IZVOR-SRV: evidence.commit-paste.post opens the source of a paste
  // as well. Its claim is shape only here; whether a Ductura document held the
  // text is decided later from the work's immutable revisions (contract
  // paste-source-v1, "Presuda"), never by refusing the segment (D2, D3).
  const pasteSource = deps.acceptPasteSource === true;
  const studioLinks = studioLinksOf(s);
  if (
    studioLinks === null ||
    (s.evidenceSchema === EVIDENCE_SEGMENT_SCHEMA_V4 &&
      (deps.acceptV4 !== true || !isOpenV4(s, pasteSource)))
  ) {
    return { status: "invalid" };
  }
  // F4S-07: no segment observed after the server's clock plus the bound.
  const now = (deps.now ?? Date.now)();
  if (!(Date.parse(s.observedEndedAt) <= now + MAX_OBSERVED_AHEAD_MS)) {
    return { status: "invalid" };
  }

  // F-099: what the acceptance would refuse for a new key is refused before
  // storage, in its order (t. 9 to 12), against the state the context read.
  // A known key stores nothing, so its retry goes on to its receipt.
  if (!context.transactionKnown) {
    const { state } = context;
    const transition = {
      baseRevision,
      predecessorSegmentHash: s.predecessorSegmentHash,
      sequenceFrom: s.sequenceFrom,
      initialDocumentHash: s.initialDocumentHash,
    };
    const row = refusedEvidenceTransition(state, transition);
    if (row !== null) {
      if (row.fault) {
        // R-194: the refusal is the answer whether or not its row could be kept.
        try {
          await deps.recordRefusedTransition?.(token, {
            documentId,
            clientTransactionId,
            ...transition,
          });
        } catch (error) {
          deps.onUnrecorded?.(error);
        }
      }
      if (row.verdict === "sequence_back") return { status: "invalid" };
      return { status: row.verdict, state };
    }
    const history = deps.history;
    // F4S-09: keep_local over a conflict stands only on a revision after M
    // written from another session; a commit over its own revisions resolved none.
    if (history !== undefined && resolution !== null) {
      const other = await history.otherSessionBetween(token, {
        documentId,
        fromRevision: resolution.conflictBaseRevision,
        toRevision: baseRevision,
        sessionId: s.sessionId,
      });
      if (other === null) {
        return { status: "unavailable", stage: "context", code: "context_failed" };
      }
      if (!other) return { status: "invalid" };
    }
    // F4S-08, F4S-V4-REPLAY: a segment of any kind is signed only when its
    // steps reproduce its document from the current revision.
    if (studioLinks.length) {
      // Marks of an import exist from v4 on.
      if (history === undefined || context.documentSchemaVersion < 4) return { status: "invalid" };
      // The commit checks the receipts again, in its own transaction.
      const matched = await deps.committer.studioReceiptsMatch(token, documentId, studioLinks);
      if (matched === null) {
        return { status: "unavailable", stage: "context", code: "context_failed" };
      }
      if (!matched) return { status: "invalid" };
    }
    if (history !== undefined) {
      const bound = studioLinks.length
        ? {
            workLimit:
              deps.studioWorkLimit ?? studioStepCheckWorkLimit(context.documentSchemaVersion),
          }
        : { budget: deps.stepCheckBudget ?? DEFAULT_STEP_CHECK_BUDGET };
      const check = async (
        run: (body: string) => Promise<"ok" | "refused" | "not_checked">,
      ): Promise<boolean> => {
        const body =
          (await history.documentAt(token, documentId, state.documentHash)) ??
          revisionZeroOf(kind, context.documentSchemaVersion);
        const verdict = body === null ? "not_checked" : await run(body);
        return verdict === "refused" || (studioLinks.length > 0 && verdict !== "ok");
      };
      const textReplayer =
        kind === "text" && deps.textReplayerOf !== undefined
          ? deps.textReplayerOf(context.documentSchemaVersion)
          : null;
      if (studioLinks.length && textReplayer === null) return { status: "invalid" };
      let refused = false;
      if (kind === "slides") {
        refused = await check((body) =>
          stepsReplayOnCurrent(body, state.documentHash, s, slidesStepReplayer, bound),
        );
      } else if (kind === "spreadsheet") {
        refused = await check((body) =>
          stepsReplayOnCurrent(body, state.documentHash, s, sheetStepReplayer, bound),
        );
      } else if (textReplayer !== null) {
        refused = await check((body) =>
          stepsReplayOnCurrent(body, state.documentHash, s, textReplayer, bound),
        );
      }
      if (refused) return { status: "invalid" };
    }
  }

  // t. 3.5: the object is written only under a key not known yet; a known key
  // names the object it already stored, so a retry writes nothing.
  const key = {
    institutionId: context.institutionId,
    evidencePackageId: context.evidencePackageId,
    segmentHash: verified.sha256,
  };
  let storageRef: string;
  if (context.transactionKnown) {
    const located = await deps.payloads.storageRefFor(key);
    if (located.status !== "ok") {
      return { status: "unavailable", stage: "storage", code: "storage_unavailable" };
    }
    storageRef = located.storageRef;
  } else {
    // Verified JCS bytes are valid UTF-8, so this decodes exactly them. The
    // route hands over a buffer it alone holds, so they are the bytes verified.
    const canonicalPayload = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
      segment,
    );
    const stored = await deps.payloads.putImmutable({ ...key, canonicalPayload });
    if (stored.status === "unavailable") {
      return { status: "unavailable", stage: "storage", code: "storage_unavailable" };
    }
    // The key is the hash of verified bytes and the server's own package, so a
    // conflict or a refusal is a fault of the store, never of the client.
    if (stored.status === "conflict") {
      return { status: "unavailable", stage: "storage", code: "storage_conflict" };
    }
    if (stored.status !== "stored" && stored.status !== "existing") {
      return { status: "unavailable", stage: "storage", code: "storage_refused" };
    }
    storageRef = stored.storageRef;
  }

  // t. 3.6: one transaction, signed in it (part a2) or left to the worker (protocol 2).
  return deps.committer.commit(
    token,
    {
      context,
      documentId,
      clientTransactionId,
      baseRevision,
      initialDocumentHash: s.initialDocumentHash,
      finalDocumentHash: s.finalDocumentHash,
      descriptor,
      storageRef,
      snapshot: snapshotText,
      aiTransferLinks: aiTransferLinksOf(s),
      ...(studioLinks.length ? { studioLinks } : {}),
      // F4-EDI-R05-SRV (B3): the client's resolution, checked in t. 3.1.
      resolution:
        resolution === null
          ? null
          : { kind: resolution.kind, conflictBaseRevision: resolution.conflictBaseRevision },
      stepsNotReceived,
      ...(interruptionCause === undefined ? {} : { interruptionCause }),
    },
    signing,
  );
}

/** A service over the committer and storage `http` hands over. */
export function createEvidenceService(deps: EvidenceCommitDependencies): EvidenceService {
  return {
    // Never throws; a fault of the runtime is a closed code, never its message.
    async commit(token, request, signing = "inline") {
      try {
        return await prepareAndCommit(deps, token, request, signing);
      } catch {
        return { status: "unavailable", stage: "repository", code: "prepare_failed" };
      }
    },
  };
}
