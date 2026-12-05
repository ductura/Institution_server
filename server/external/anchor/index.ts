// Public interface of the anchor port (EVID-JAVNO-SIDRO): the publication of
// the daily checkpoint outside our infrastructure and its witnesses (C2SP
// tlog-witness). Other areas import from here only. The worker's composition
// root passes both clients to the daily checkpoint job; tests use fakes.
export {
  anchorUrl,
  MAX_ANCHOR_URL_LENGTH,
  MAX_ANCHOR_VKEY_LENGTH,
  MAX_ANCHOR_WITNESSES,
  MAX_ANCHOR_WITNESSES_TEXT,
  parseAnchorConfig,
  type AnchorConfig,
  type AnchorConfigInput,
  type AnchorConfigProblem,
  type AnchorConfigResult,
  type AnchorWitnessConfig,
} from "./config.ts";
export {
  addCheckpointBody,
  decimalSize,
  ANCHOR_REQUEST_TIMEOUT_MS,
  createNotePublisher,
  createWitnessClient,
  MAX_PUBLISHED_NOTE_BYTES,
  MAX_WITNESS_RESPONSE_BYTES,
  type AnchorFetch,
  type AnchorHttpDeps,
  type PublisherAnswer,
  type WitnessClientAnswer,
} from "./http.ts";
