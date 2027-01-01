export {
  type CallGate,
  createSourceLookup,
  type LookupResult,
  type SourceLookup,
} from "./catalogue.ts";
export {
  parseSourceIdentifier,
  SOURCE_IDENTIFIER_MAX_LENGTH,
  type SourceIdentifier,
} from "./identifier.ts";
export type { SourceMetadata } from "./metadata.ts";
export {
  createSourceSearch,
  parseSourceQuery,
  SOURCE_SEARCH_MAX_LENGTH,
  SOURCE_SEARCH_MAX_RESULTS,
  SOURCE_SEARCH_MIN_LENGTH,
  type SourceSearch,
  type SourceSearchHit,
  type SourceSearchResult,
} from "./search.ts";
export {
  type CitationCheck,
  type CitationReference,
  createCitationCheck,
  isDoi,
  normalizeDoi,
} from "./citation-check.ts";
export { storedSourceReference } from "./stored-source-reference.ts";
