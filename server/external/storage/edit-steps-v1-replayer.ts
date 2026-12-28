import { createHash } from "node:crypto";

import type { Node as PmNode } from "@tiptap/pm/model";

import { EDIT_STEP_FORMAT_V1 } from "../../domain/document/edit-step.ts";
import type { EvidenceStepReplayerV2 } from "../../domain/forensics/evidence-replay-v2.ts";
import type { EvidenceEventV5 } from "../../domain/forensics/evidence-segment-v2.ts";

import { blockwiseDigest } from "./edit-steps-digest.ts";
import {
  editStepsV1Canonical,
  loadEditStepsV1Document,
  refuse,
  removedRangeCanonical,
  runEditStepsV1,
  type RemovedRangeClaim,
  type StepBoundary,
} from "./edit-steps-v1-rules.ts";

/**
 * Server replayer of `ductus-edit-steps-v1` (B-12, first step). The rules are
 * in `edit-steps-v1-rules.ts`, shared with the browser; this driver checks
 * each removed-range hash synchronously with `node:crypto`, at the point the
 * rules ask for it. The browser driver is `edit-steps-v1-browser-replayer.ts`.
 */

export { EditStepReplayRefusal } from "./edit-steps-v1-rules.ts";

const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/**
 * `removedSha256` of the range `from..to` of `document` (definition at
 * `removedRangeCanonical`, BACKEND 4.1). Capture computes the same value on
 * the client before it sends the step.
 */
export function removedRangeSha256(document: PmNode, from: number, to: number): string {
  return sha256Hex(removedRangeCanonical(document, from, to));
}

/** A claim whose recorded hash is that of its text. */
export function* recordedHolds({ canonical, recorded }: RemovedRangeClaim) {
  yield;
  return sha256Hex(canonical) === recorded;
}

/** One event in parts, each claim checked by `holds` at the point the rules ask for it. */
export function* checkClaims<TDocument>(
  run: Generator<RemovedRangeClaim | StepBoundary | number, TDocument, void>,
  holds: (claim: RemovedRangeClaim) => Generator<number | void, boolean, void>,
): Generator<number | void, TDocument, void> {
  for (let next = run.next(); ; next = run.next()) {
    if (next.done) return next.value;
    if (next.value === null) yield;
    else if (typeof next.value === "number") yield next.value;
    else if (!(yield* holds(next.value))) refuse("removed_range_hash");
  }
}

/** The result of an event applied in parts, without stopping between them. */
export function toEnd<TDocument>(run: Generator<number | void, TDocument, void>): TDocument {
  for (;;) {
    const next = run.next();
    if (next.done) return next.value;
  }
}

const digestV1 = blockwiseDigest<PmNode>({
  toCanonical: editStepsV1Canonical,
  documentOf: (document) => document,
  withDocument: (_document, next) => next,
  bare: (document) => document,
  besideDocument: () => [],
});

/** Replayer of `ductus-edit-steps-v1` for `replayEvidenceSegmentsV2`. */
export function createEditStepsV1Replayer() {
  return {
    transactionFormat: EDIT_STEP_FORMAT_V1,
    load: loadEditStepsV1Document,
    apply: (document: PmNode, event: EvidenceEventV5) =>
      toEnd(checkClaims(runEditStepsV1(document, event), recordedHolds)),
    applyInParts: (document: PmNode, event: EvidenceEventV5) =>
      checkClaims(runEditStepsV1(document, event), recordedHolds),
    toCanonical: editStepsV1Canonical,
    digest: digestV1,
  } satisfies EvidenceStepReplayerV2<PmNode>;
}
