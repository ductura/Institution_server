// R-12. Isolated pre-commit check. Scope and accepted revisions must come
// from one trusted snapshot under the work lock, never from a browser.
// A match is neither authority to write nor proof of authorship or intent.
// No marker may be made without the corresponding verified new receipt.
import {
  canonicalizeJcs,
  EDIT_STEP_FORMAT_V4,
  REVISION_ZERO_V4_JCS,
  sha256WebCrypto,
  verifyEvidenceChainLinkV2,
  type CanonicalDocumentV4,
  type EvidenceChainPositionV2,
  type EvidenceStepReplayerV2,
  type JcsJsonValue,
  type ParagraphNodeV4,
} from "../domain/index.ts";

type Scope = { institutionId: string; documentId: string; ownerId: string; packageId: string };
type Accepted = Scope & {
  revision: number;
  segmentHash: string;
  payload: string;
  senderId: string;
};
type Snapshot = Scope & {
  role: "student" | "teacher";
  actorId: string;
  editable: boolean;
  submitted: boolean;
  individual: boolean;
  clientReportedMissingSteps: boolean;
  revision: number;
  segmentHash: string;
  contentHash: string;
  accepted: readonly Accepted[];
};

type Claim = Scope & {
  baseRevision: number;
  baseHash: string;
  baseContentHash: string;
  sourceRevision: number;
  sourceId: string;
  deletionHash: string;
  deletionSequence: number;
  deletionStep: number;
  targetHash: string;
  targetSequence: number;
  firstStep: number;
  lastStep: number;
  newId: string;
  afterId: string;
};

type DocumentState = {
  doc: { content: { size: number }; child(index: number): { nodeSize: number } };
};

function sameScope(a: Scope, b: Scope) {
  return (
    a.institutionId === b.institutionId &&
    a.documentId === b.documentId &&
    a.ownerId === b.ownerId &&
    a.packageId === b.packageId
  );
}

// Only plain top-level paragraphs with text and its marks. No unresolved
// references, groups or hidden nested identifiers in this first model.
function paragraphs(doc: CanonicalDocumentV4) {
  return (
    doc.schemaVersion === 4 &&
    doc.nodes.every(
      (node) =>
        node.type === "paragraph" &&
        node.variantGroup === undefined &&
        node.children.every((child) => child.type === "text"),
    )
  );
}

/** Steps are zero-based within the named event, never grouped display indices.
 * Recognises a whole paragraph deletion and a single append with its ID step. */
export async function matchesParagraphReturn<T extends DocumentState>(
  snapshot: Snapshot,
  claim: Claim,
  proposed: string,
  replayer: EvidenceStepReplayerV2<T>,
): Promise<boolean> {
  try {
    const state = { ...snapshot },
      c = { ...claim };
    const rows = state.accepted.map((row) => ({ ...row }));
    if (
      !sameScope(state, c) ||
      !state.ownerId ||
      !state.institutionId ||
      !state.packageId ||
      state.role !== "student" ||
      state.actorId !== state.ownerId ||
      state.individual !== true ||
      state.submitted !== false ||
      state.editable !== true ||
      state.clientReportedMissingSteps !== false ||
      replayer.transactionFormat !== EDIT_STEP_FORMAT_V4 ||
      state.revision !== rows.length ||
      c.baseRevision !== state.revision ||
      c.baseHash !== state.segmentHash ||
      c.baseContentHash !== state.contentHash ||
      !Number.isSafeInteger(c.sourceRevision) ||
      c.sourceRevision < 1 ||
      c.sourceRevision >= state.revision ||
      c.sourceId === c.newId ||
      c.deletionStep !== 0 ||
      c.firstStep !== 0 ||
      c.lastStep !== 1
    )
      return false;

    let previous: EvidenceChainPositionV2 | null = null;
    let current = replayer.load(JSON.parse(REVISION_ZERO_V4_JCS) as JcsJsonValue);
    let contentHash = await sha256WebCrypto(REVISION_ZERO_V4_JCS);
    let removed: ParagraphNodeV4 | undefined;
    for (let i = 0; i <= rows.length; i++) {
      const target = i === rows.length;
      const deletion = i === c.sourceRevision;
      const row = rows[i];
      if (
        !target &&
        (!row || !sameScope(state, row) || row.senderId !== state.ownerId || row.revision !== i + 1)
      )
        return false;
      if (
        target &&
        (contentHash !== state.contentHash || previous?.segmentHash !== state.segmentHash)
      )
        return false;
      const link = await verifyEvidenceChainLinkV2(previous, target ? proposed : row!.payload);
      if (
        !link.ok ||
        link.discontinuity !== null ||
        link.position.segmentHash !== (target ? c.targetHash : row!.segmentHash)
      )
        return false;
      const { segment } = link.verified;
      if (
        segment.documentId !== state.documentId ||
        segment.captureContext.transactionFormat !== EDIT_STEP_FORMAT_V4 ||
        segment.initialDocumentHash !== contentHash ||
        segment.sequenceFrom !== (previous?.sequenceTo ?? 0) + 1 ||
        ((target || deletion) && segment.events.length !== 1)
      )
        return false;
      previous = link.position;
      for (const event of segment.events) {
        const before = replayer.toCanonical(current) as CanonicalDocumentV4;
        if (
          event.beforeDocumentHash !== contentHash ||
          !paragraphs(before) ||
          before.nodes.some((n) => n.id === c.newId)
        )
          return false;
        const [step, id] = event.steps;
        const next = replayer.apply(current, event);
        const canonical = replayer.toCanonical(next);
        const after = canonical as CanonicalDocumentV4;
        const text = canonicalizeJcs(canonical);
        contentHash = await sha256WebCrypto(text);
        if (!paragraphs(after) || contentHash !== event.afterDocumentHash) return false;
        if (deletion) {
          const index = before.nodes.findIndex((n) => n.id === c.sourceId);
          const node = before.nodes[index];
          if (
            !node ||
            node.type !== "paragraph" ||
            !node.children.some((child) => child.type === "text" && child.text.trim())
          )
            return false;
          const from = before.nodes
            .slice(0, index)
            .reduce((sum, _, j) => sum + current.doc.child(j).nodeSize, 0);
          if (
            c.deletionHash !== previous.segmentHash ||
            c.deletionSequence !== event.sequence ||
            event.steps.length !== 1 ||
            step?.stepType !== "replace" ||
            step.from !== from ||
            step.to !== from + current.doc.child(index).nodeSize ||
            step.slice !== undefined ||
            text !==
              canonicalizeJcs({ ...before, nodes: before.nodes.filter((_, j) => j !== index) })
          )
            return false;
          removed = node;
        } else if (target) {
          const end = current.doc.content.size;
          return (
            !!removed &&
            before.nodes.at(-1)?.id === c.afterId &&
            event.source === "unattributed" &&
            event.sequence === c.targetSequence &&
            event.steps.length === 2 &&
            step?.stepType === "replace" &&
            // A closed block at the boundary or the editor’s open slice just inside it.
            (step.from === end || step.from === end - 1) &&
            step.to === step.from &&
            id?.stepType === "attr" &&
            id.attr === "nodeId" &&
            id.pos === end &&
            id.value === c.newId &&
            text ===
              canonicalizeJcs({ ...before, nodes: [...before.nodes, { ...removed, id: c.newId }] })
          );
        } else if (
          removed &&
          (event.steps.length !== 1 ||
            step?.stepType !== "replace" ||
            step.from !== step.to ||
            before.nodes.length !== after.nodes.length ||
            before.nodes.some((n, j) => n.id !== after.nodes[j]?.id))
        )
          return false;
        if (after.nodes.some((n) => n.id === c.newId || (removed && n.id === c.sourceId)))
          return false;
        current = next;
      }
    }
  } catch {
    // A malformed or unreplayable record cannot establish a relationship.
    return false;
  }
  return false;
}
