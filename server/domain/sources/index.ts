// Public interface of server/domain/sources; other folders import only this file.
export {
  REFERENCE_FOUND_MIN,
  REFERENCE_PROBABLE_MIN,
  looksDomestic,
  normalizeReferenceText,
  referenceQuery,
  titleSimilarity,
  verdictFromCandidates,
  verdictFromDoi,
  type CatalogueCandidate,
  type ReferenceExistence,
  type ReferenceToCheck,
  type ReferenceVerdict,
} from "./existence.ts";
