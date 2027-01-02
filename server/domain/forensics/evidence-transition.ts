// R-194: the table of transitions of the record of origin for a new key, in one
// place. The first row that matches decides; what matches none is allowed. The
// database keeps the same table for the row of fault (20270102190000).

/** What the server holds of a work when a segment arrives. */
export type EvidenceTransitionState = {
  readonly currentRevision: number;
  readonly documentHash: string;
  readonly headSegmentHash: string | null;
  readonly lastSequenceTo: number;
};

/** What a segment says of the state it continues. */
export type EvidenceTransition = {
  readonly baseRevision: number;
  readonly predecessorSegmentHash: string | null;
  readonly sequenceFrom: number;
  readonly initialDocumentHash: string;
};

type Row = {
  readonly verdict: "stale_base" | "chain_conflict" | "sequence_back" | "not_continuous";
  /** An impossible transition of the record; false is an ordinary conflict of two devices. */
  readonly fault: boolean;
  readonly when: (state: EvidenceTransitionState, next: EvidenceTransition) => boolean;
};

export const EVIDENCE_TRANSITIONS = [
  {
    verdict: "stale_base",
    fault: false,
    when: (state, next) => next.baseRevision !== state.currentRevision,
  },
  {
    verdict: "chain_conflict",
    fault: true,
    when: (state, next) => next.predecessorSegmentHash !== state.headSegmentHash,
  },
  {
    verdict: "sequence_back",
    fault: true,
    when: (state, next) => next.sequenceFrom <= state.lastSequenceTo,
  },
  {
    verdict: "not_continuous",
    fault: true,
    when: (state, next) =>
      next.sequenceFrom !== state.lastSequenceTo + 1 ||
      next.initialDocumentHash !== state.documentHash,
  },
] as const satisfies readonly Row[];

export type RefusedEvidenceTransition = (typeof EVIDENCE_TRANSITIONS)[number];

/** The row that refuses the transition, or null for an allowed one. */
export function refusedEvidenceTransition(
  state: EvidenceTransitionState,
  next: EvidenceTransition,
): RefusedEvidenceTransition | null {
  return EVIDENCE_TRANSITIONS.find((row) => row.when(state, next)) ?? null;
}
