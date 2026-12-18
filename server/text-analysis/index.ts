// Public interface of server/text-analysis; other folders import only this file. The
// sentence-role model (RAZ-3) has its own index, server/text-analysis/model/index.ts,
// which the training script reads; what the server needs of it is re-exported here.
export { foldHr, wordsOf } from "./fold.ts";
export { ABBREVIATIONS, splitSentences, type Sentence } from "./split.ts";
export { ENDINGS, stemHr } from "./stem.ts";
export { workTextBlocks } from "./blocks.ts";
// RAZ-4: the model at prediction time, for the route work.sentence-roles.get.
export {
  ROLE_CODES,
  ROLE_LABELS,
  ROLE_MODEL_V1,
  ROLE_MODEL_V1_RELEASED,
  sentenceRolesOf,
  type RoleCode,
  type RoleWeights,
  type SentenceRole,
} from "./model/index.ts";
