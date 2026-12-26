// Public interface of the client of the similarity service (PODUDARNOST-SRV, D-260).
export {
  createSimilarityClient,
  SIMILARITY_MAX_ANSWER_BYTES,
  SIMILARITY_TIMEOUT_MS,
  type SimilarityClient,
  type SimilarityClientDeps,
  type SimilaritySubject,
  type SourceCopy,
} from "./client.ts";
export { type SimilarityAnswer, similarityAnswerOf } from "./report.ts";
