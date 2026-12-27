// Public interface of server/domain/text; other folders import only this file.
export {
  bounded,
  isBounded,
  MAX_COMBINING_MARKS,
  nfcInParts,
  nfcOf,
  TextOutOfBounds,
} from "./bounded.ts";
export { compareHr } from "./compare-hr.ts";
