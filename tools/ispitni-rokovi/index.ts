export { checkTerms, academicWindow } from "./checks.ts";
export { extractErf } from "./extract-erf.ts";
export { extractFpz } from "./extract-fpz.ts";
export {
  createFetcher,
  parseRobots,
  robotsAllows,
  USER_AGENT,
  MIN_INTERVAL_MS,
} from "./fetcher.ts";
export { buildProposal, diffProposals, sortTerms } from "./proposal.ts";
export { runCollector } from "./run.ts";
export { loadSources, parseSources } from "./sources.ts";
export { parseState, readState } from "./state.ts";
export type * from "./types.ts";
