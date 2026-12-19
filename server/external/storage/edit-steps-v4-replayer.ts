import { createHash } from "node:crypto";

import {
  EDIT_STEP_FORMAT_V4,
  EDIT_STEP_FORMAT_V5,
  type EvidenceEventV3,
  type EvidenceStepReplayerV2,
} from "../../domain/index.ts";

import { refuse } from "./edit-steps-v1-rules.ts";
import {
  editStepsV4Canonical,
  editStepsV5Canonical,
  loadEditStepsV4Document,
  loadEditStepsV5Document,
  runEditStepsV4,
  runEditStepsV5,
  type EditStepsV4Document,
  type EditStepsV4Run,
} from "./edit-steps-v4-rules.ts";

/**
 * Server replayer of `ductus-edit-steps-v4` (KR-V4-SRV, contract
 * document-schema-v4 §9 and §11). The rules are in `edit-steps-v4-rules.ts`;
 * this driver checks each claim (a removed range, an old source record or
 * the old cover) synchronously with `node:crypto`, at the point the rules ask
 * for it, as the v1 to v3 drivers do.
 */

const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** Replayer of `ductus-edit-steps-v4` for `replayEvidenceSegmentsV2`. */
export function createEditStepsV4Replayer(): EvidenceStepReplayerV2<EditStepsV4Document> {
  return {
    transactionFormat: EDIT_STEP_FORMAT_V4,
    load: loadEditStepsV4Document,
    apply(state, event: EvidenceEventV3) {
      return applyRun(runEditStepsV4(state, event));
    },
    toCanonical: editStepsV4Canonical,
  };
}

/**
 * Replayer of `ductus-edit-steps-v5` (ED-OGL-POPISI-SRV-2, document-schema-v5
 * §9): the v4 rules over the schema of v5. It loads only a document v5 and
 * reads only steps of v5, as the v4 replayer only v4.
 */
export function createEditStepsV5Replayer(): EvidenceStepReplayerV2<EditStepsV4Document> {
  return {
    transactionFormat: EDIT_STEP_FORMAT_V5,
    load: loadEditStepsV5Document,
    apply(state, event: EvidenceEventV3) {
      return applyRun(runEditStepsV5(state, event));
    },
    toCanonical: editStepsV5Canonical,
  };
}

/** Runs one event, checking each claim's hash at the point the rules ask for it. */
function applyRun(run: EditStepsV4Run): EditStepsV4Document {
  for (let next = run.next(); ; next = run.next()) {
    if (next.done) {
      return next.value;
    }
    if (sha256Hex(next.value.canonical) !== next.value.recorded) {
      refuse("removed_range_hash");
    }
  }
}
