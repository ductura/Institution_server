// Public interface of the sentence-role model (RAZ-3-MODEL). The weights are a
// versioned file written by scripts/raz-model/train.ts; a new version is a new
// file and a new export, never an edit of the old one.
import weightsV1 from "./weights-v1.json" with { type: "json" };

import { checkWeights, type RoleWeights } from "./predict.ts";

export { ROLE_LABELS, sentenceFeatures, type RoleLabel, type SentenceInBlock } from "./features.ts";
export {
  bestRole,
  checkWeights,
  predictBlockRoles,
  type BlockRoles,
  type RoleWeights,
} from "./predict.ts";

/** Model v1, checked against ROLE_LABELS when this module loads. */
export const ROLE_MODEL_V1: RoleWeights = {
  version: weightsV1.version,
  labels: weightsV1.labels,
  weights: weightsV1.weights,
};
checkWeights(ROLE_MODEL_V1);
