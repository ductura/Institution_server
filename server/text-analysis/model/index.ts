// Public interface of the sentence-role model (RAZ-3-MODEL). The weights are a
// versioned file written by scripts/raz-model/train.ts; a new version is a new
// file and a new export, never an edit of the old one.
import weightsV1 from "./weights-v1.json" with { type: "json" };

import { checkWeights, type RoleWeights } from "./predict.ts";
import { ROLE_MODEL_V1_MEASUREMENT, roleModelReleased } from "./release.ts";

export { ROLE_LABELS, sentenceFeatures, type RoleLabel, type SentenceInBlock } from "./features.ts";
export {
  bestRole,
  checkWeights,
  predictBlockRoles,
  type BlockRoles,
  type RoleWeights,
} from "./predict.ts";
export {
  MAIN_ROLES,
  PRE_CHECK_FILE,
  RELEASE_F1,
  RELEASE_KAPPA,
  ROLE_MODEL_V1_MEASUREMENT,
  roleModelReleased,
  TEST_SET_FILE,
  type RoleMeasurement,
} from "./release.ts";
export {
  ROLE_CODES,
  roleCodeOf,
  sentenceRolesOf,
  type RoleCode,
  type SentenceRole,
  type WorkBlockText,
} from "./roles.ts";

/** Model v1, checked against ROLE_LABELS when this module loads. */
export const ROLE_MODEL_V1: RoleWeights = {
  version: weightsV1.version,
  labels: weightsV1.labels,
  weights: weightsV1.weights,
};
checkWeights(ROLE_MODEL_V1);

/** Whether model v1 may answer at all (plan §6.5); a route checks this before it reads a text. */
export const ROLE_MODEL_V1_RELEASED: boolean = roleModelReleased(
  ROLE_MODEL_V1.version,
  ROLE_MODEL_V1_MEASUREMENT,
);
