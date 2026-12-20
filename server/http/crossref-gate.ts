import type { CallGate } from "../source-lookup/index.ts";

/** One Crossref call per second per process, shared by the DOI lookup and the free-text search (D-232). */
export const CROSSREF_GATE: CallGate = { at: 0 };

/** One OpenAlex call per second per process, shared by every citation check (D-232). */
export const OPENALEX_GATE: CallGate = { at: 0 };
