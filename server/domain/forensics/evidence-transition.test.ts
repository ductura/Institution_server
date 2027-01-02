import { describe, expect, it } from "vitest";

import { EVIDENCE_TRANSITIONS, refusedEvidenceTransition } from "./evidence-transition.ts";

// R-194: every combination of the four facts, against the table written out
// by hand. Exactly one combination is allowed.
describe("refusedEvidenceTransition", () => {
  const state = {
    currentRevision: 3,
    documentHash: "d".repeat(64),
    headSegmentHash: "b".repeat(64),
    lastSequenceTo: 7,
  };
  const next = {
    baseRevision: 3,
    predecessorSegmentHash: "b".repeat(64),
    sequenceFrom: 8,
    initialDocumentHash: "d".repeat(64),
  };

  it("allows only the transition that continues the record, and the first segment of an empty one", () => {
    expect(refusedEvidenceTransition(state, next)).toBeNull();
    const empty = { ...state, headSegmentHash: null, lastSequenceTo: 0 };
    const first = { ...next, predecessorSegmentHash: null, sequenceFrom: 1 };
    expect(refusedEvidenceTransition(empty, first)).toBeNull();
    expect(refusedEvidenceTransition(empty, next)?.verdict).toBe("chain_conflict");
    expect(refusedEvidenceTransition(state, first)?.verdict).toBe("chain_conflict");
  });

  it("refuses every other combination by the first row that matches", () => {
    let allowed = 0;
    for (const baseRevision of [2, 3, 4]) {
      for (const predecessorSegmentHash of [null, "b".repeat(64), "c".repeat(64)]) {
        for (const sequenceFrom of [1, 7, 8, 9]) {
          for (const initialDocumentHash of ["d".repeat(64), "e".repeat(64)]) {
            const row = refusedEvidenceTransition(state, {
              baseRevision,
              predecessorSegmentHash,
              sequenceFrom,
              initialDocumentHash,
            });
            const expected =
              baseRevision !== 3
                ? "stale_base"
                : predecessorSegmentHash !== "b".repeat(64)
                  ? "chain_conflict"
                  : sequenceFrom < 8
                    ? "sequence_back"
                    : sequenceFrom > 8 || initialDocumentHash !== "d".repeat(64)
                      ? "not_continuous"
                      : undefined;
            if (expected === undefined) allowed += 1;
            expect(row?.verdict).toBe(expected);
          }
        }
      }
    }
    expect(allowed).toBe(1);
  });

  it("takes only a stale base for an ordinary conflict, never for a fault", () => {
    expect(EVIDENCE_TRANSITIONS.filter((row) => !row.fault).map((row) => row.verdict)).toEqual([
      "stale_base",
    ]);
  });
});
