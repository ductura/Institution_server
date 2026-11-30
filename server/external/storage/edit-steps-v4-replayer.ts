import { createHash } from "node:crypto";

import {
  EDIT_STEP_FORMAT_V4,
  type EvidenceEventV3,
  type EvidenceStepReplayerV2,
} from "../../domain/index.ts";

import { refuse } from "./edit-steps-v1-rules.ts";
import {
  editStepsV4Canonical,
  loadEditStepsV4Document,
  runEditStepsV4,
  type EditStepsV4Document,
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
    apply(state: EditStepsV4Document, event: EvidenceEventV3): EditStepsV4Document {
      const run = runEditStepsV4(state, event);
      for (let next = run.next(); ; next = run.next()) {
        if (next.done) {
          return next.value;
        }
        if (sha256Hex(next.value.canonical) !== next.value.recorded) {
          refuse("removed_range_hash");
        }
      }
    },
    toCanonical: editStepsV4Canonical,
  };
}
