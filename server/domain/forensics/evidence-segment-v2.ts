import { EDIT_STEP_FORMAT_V1, EDIT_STEP_FORMAT_V3, parseEditSteps } from "../document/index.ts";
import { parseSheetSteps } from "../sheet/model/index.ts";
import { parseSlideSteps } from "../slides/model/index.ts";
import { sha256WebCrypto } from "./crypto.ts";
import { canonicalizeJcs, type JcsJsonValue } from "./jcs.ts";

export const EVIDENCE_SEGMENT_SCHEMA_V2 = "ductus-evidence-segment-v2" as const;
export const EVIDENCE_CANONICALIZATION_V2 = "RFC8785-JCS" as const;
export const EVIDENCE_HASH_ALGORITHM_V2 = "sha256" as const;

/**
 * What a change of the document is attributed to. The set is closed: a value
 * outside it is refused, and a new one needs a new format version.
 *
 * Attribution is positive or absent (D-54, owner decisions of 10 October 2026).
 * `editor` is written only for a change the capture layer positively
 * attributed to typing in the editor, never for want of a better value.
 * `composition` is written only when the capture layer has positive proof
 * that the character was composed with physical keys. In every other case,
 * also when there is no proof or the proof is ambiguous, `keyless-input` is
 * written. `keyless-input` is text entered without key events (dictation, an
 * on-screen keyboard, an input method with no such proof); its size is the
 * size of its steps. Every change with no positive attribution is
 * `unattributed`, and so is a paste or a drop whose event cannot be relied on.
 * The server cannot observe attribution: it keeps the set closed, and the
 * capture layer keeps these rules. The ninth value, `citation-form`, came with
 * a new format version, v3 (below).
 */
export const EVIDENCE_SOURCES_V2 = [
  "editor",
  "paste",
  "cut",
  "drop",
  "composition",
  "system-replacement",
  "keyless-input",
  "unattributed",
] as const;

export type EvidenceSourceV2 = (typeof EVIDENCE_SOURCES_V2)[number];

/**
 * Format v3 (owner decision on #87, "Idemo v3"; contract on #896) is v2 with
 * one more source: `citation-form`, text the Literatura form inserted, and
 * only that. Every other rule of v2 holds for v3 unchanged. A segment is
 * written as v3 only when one of its events is `citation-form`
 * (`evidenceSchemaForEvents`), so every other segment keeps its v2 bytes; a v2
 * segment never carries `citation-form`. A package may hold v2 and v3
 * segments in any order, since a tab opened before v3 keeps writing v2.
 */
export const EVIDENCE_SEGMENT_SCHEMA_V3 = "ductus-evidence-segment-v3" as const;

export const EVIDENCE_SOURCES_V3 = [...EVIDENCE_SOURCES_V2, "citation-form"] as const;

export type EvidenceSourceV3 = (typeof EVIDENCE_SOURCES_V3)[number];

/**
 * A source the capture layer writes today. v4 sources are written only by the
 * client capture step of the v4 contract (step 5), which widens this type.
 */
export type EvidenceSource = EvidenceSourceV3;

/**
 * The editor models a segment may name. The list is closed, like the step
 * format: a free text here could carry anything, a time included (B-8, #155).
 */
export const EVIDENCE_EDITOR_MODELS_V2 = ["prosemirror"] as const;

export type EvidenceStepV2 = { [key: string]: JcsJsonValue };

/**
 * An event has no time of its own (D-24, D-56): events are ordered by
 * `sequence` alone, and the segment carries two whole minutes.
 */
export type EvidenceEventV2 = {
  sequence: number;
  source: EvidenceSourceV2;
  steps: EvidenceStepV2[];
  touchedNodeIds?: string[];
  beforeDocumentHash: string;
  afterDocumentHash: string;
};

/**
 * The step format of a work of document v4 (docs/contracts/document-schema-v4.md
 * §9, SRV-10E). Its steps are read by the document's own `parseEditSteps`
 * (KR-V4-SRV, `parseEditStepsV4`), never by a second reader here.
 */
export const EVIDENCE_TRANSACTION_FORMAT_V4 = "ductus-edit-steps-v4" as const;

/**
 * The step format of a work of document v5 (docs/contracts/document-schema-v5.md
 * §9, ED-OGL-POPISI-SRV-2), read by the document's own `parseEditSteps`.
 */
export const EVIDENCE_TRANSACTION_FORMAT_V5 = "ductus-edit-steps-v5" as const;

/**
 * The step formats a segment may name (SRV-7F, SRV-10E): `ductus-edit-steps-v1`,
 * `ductus-edit-steps-v3` of a work of document v3 (docs/contracts/
 * document-schema-v3.md §5 t. 7, §7), `ductus-edit-steps-v4` of a work of
 * document v4 and `ductus-edit-steps-v5` of a work of document v5. Which of them a work takes is the server's acceptance's to
 * decide against the version of the work's revision 0, with
 * `evidenceTransactionFormatOfWork`, never this check's.
 * `ductus-edit-steps-v2` is not taken here yet.
 */
export const EVIDENCE_TRANSACTION_FORMATS = [
  EDIT_STEP_FORMAT_V1,
  EDIT_STEP_FORMAT_V3,
  EVIDENCE_TRANSACTION_FORMAT_V4,
  EVIDENCE_TRANSACTION_FORMAT_V5,
] as const;

export type EvidenceTransactionFormat = (typeof EVIDENCE_TRANSACTION_FORMATS)[number];

/**
 * The step format of a spreadsheet work (SRV-V14-SHEET-COMMIT t. 1). Its steps
 * are read by the spreadsheet's own `parseSheetSteps`, never by a second reader
 * here. Written out, not imported: server/domain/sheet imports this folder, so
 * a constant read from it while the modules load could still be unset. A test
 * ties it to `SHEET_STEP_FORMAT_V1`.
 */
export const EVIDENCE_SHEET_TRANSACTION_FORMAT_V1 = "ductus-sheet-steps-v1" as const;

/** The step format of a slides work, read by `parseSlideSteps`; as above, tied to `SLIDE_STEP_FORMAT_V1`. */
export const EVIDENCE_SLIDE_TRANSACTION_FORMAT_V1 = "ductus-slide-steps-v1" as const;

/**
 * Every step format a segment may name: the text formats above and the
 * spreadsheet and slides formats (SRV-V14-PARSERI-BEZ-NODE). One check for the
 * client and the server: the readers carry no Node module, so the browser
 * bundle holds them too (granica 8, #638). Which format a work takes is still
 * the server's acceptance's to decide by the kind of the work
 * (server/evidence/service.ts), never this check's: a text work takes only its
 * own text format, a spreadsheet work only the spreadsheet one.
 */
export const EVIDENCE_SEGMENT_TRANSACTION_FORMATS = [
  ...EVIDENCE_TRANSACTION_FORMATS,
  EVIDENCE_SHEET_TRANSACTION_FORMAT_V1,
  EVIDENCE_SLIDE_TRANSACTION_FORMAT_V1,
] as const;

export type EvidenceSegmentTransactionFormat =
  (typeof EVIDENCE_SEGMENT_TRANSACTION_FORMATS)[number];

/** The one step format a work of each document version takes (v4 §9 t. 9). */
const FORMAT_OF_WORK: ReadonlyMap<unknown, EvidenceTransactionFormat> = new Map<
  unknown,
  EvidenceTransactionFormat
>([
  [1, EDIT_STEP_FORMAT_V1],
  [2, EDIT_STEP_FORMAT_V1],
  [3, EDIT_STEP_FORMAT_V3],
  [4, EVIDENCE_TRANSACTION_FORMAT_V4],
  [5, EVIDENCE_TRANSACTION_FORMAT_V5],
]);

/**
 * The step format a work takes, by the document version of its revision 0:
 * `ductus-edit-steps-v1` for v1 and v2, `-v3` for v3, `-v4` for v4 and `-v5`
 * for v5. Any other version takes none (`null`), so a segment of it is refused.
 */
export function evidenceTransactionFormatOfWork(
  schemaVersion: unknown,
): EvidenceTransactionFormat | null {
  return FORMAT_OF_WORK.get(schemaVersion) ?? null;
}

export type EvidenceCaptureContextV2 = {
  editorModel: (typeof EVIDENCE_EDITOR_MODELS_V2)[number];
  transactionFormat: EvidenceSegmentTransactionFormat;
};

export type EvidenceSegmentV2 = {
  evidenceSchema: typeof EVIDENCE_SEGMENT_SCHEMA_V2;
  canonicalization: typeof EVIDENCE_CANONICALIZATION_V2;
  hashAlgorithm: typeof EVIDENCE_HASH_ALGORITHM_V2;
  documentId: string;
  sessionId: string;
  segmentId: string;
  sequenceFrom: number;
  sequenceTo: number;
  observedStartedAt: string;
  observedEndedAt: string;
  initialDocumentHash: string;
  finalDocumentHash: string;
  predecessorSegmentHash: string | null;
  events: EvidenceEventV2[];
  captureContext: EvidenceCaptureContextV2;
  evidenceProfileId: string;
};

export type EvidenceEventV3 = Omit<EvidenceEventV2, "source"> & { source: EvidenceSourceV3 };

export type EvidenceSegmentV3 = Omit<EvidenceSegmentV2, "evidenceSchema" | "events"> & {
  evidenceSchema: typeof EVIDENCE_SEGMENT_SCHEMA_V3;
  events: EvidenceEventV3[];
};

/**
 * Format v4 (contract docs/contracts/evidence-segment-v4.md, O-4 confirmed on
 * #87; attack plan #1659) is v3 with three additions to the closed set of an
 * event, and nothing else:
 *
 * - source `import` (M8), with `importId` and `importManifestSha256`, the id
 *   and hash of the import manifest the server created;
 * - source `ai-transfer` (M9), with `aiTransferId` and `aiTransferSha256`, the
 *   id and hash of the transfer record the server created;
 * - an optional `pasteOrigin` on `paste` only (D-58): the claimed origin, an
 *   AI response or a source notebook item, and the hash of the pasted text.
 *   PASTE-IZVOR-SRV (docs/contracts/paste-source-v1.md) adds the kind
 *   `ductura-document`: a Ductura document of the same student, the same work
 *   when `refId` is the segment's `documentId`;
 * - PASTE-IZVOR-SRV: an optional `pasteExternal` on `paste` only, never beside
 *   a `pasteOrigin`: the class of the clipboard of a paste from outside
 *   Ductura (`word`, `web` or `other`), read by the editor from the clipboard's
 *   MIME types and HTML trace. No URL, title or text of the source.
 *
 * Each added key appears only with its source and is required with it, except
 * the two optional keys of `paste`. A v4 segment carries at least one of
 * them, so every content has exactly one
 * schema, the one `evidenceSchemaForEvents` picks. The format checks shape
 * only: that a binding hash matches its record, and that `textSha256` matches
 * the steps, is checked by the server and by replay (contract steps 3 and 4).
 */
export const EVIDENCE_SEGMENT_SCHEMA_V4 = "ductus-evidence-segment-v4" as const;

export const EVIDENCE_SOURCES_V4 = [...EVIDENCE_SOURCES_V3, "import", "ai-transfer"] as const;

export type EvidenceSourceV4 = (typeof EVIDENCE_SOURCES_V4)[number];

/**
 * What a `pasteOrigin` may name. The set is closed, like the sources.
 * `ductura-document` (PASTE-IZVOR-SRV): a Ductura document of the same
 * student, by its document id; the same work when it is the segment's own.
 */
export const EVIDENCE_PASTE_ORIGIN_KINDS_V4 = [
  "ai-response",
  "source-notebook",
  "ductura-document",
] as const;

/**
 * PASTE-IZVOR-SRV: the class of the clipboard of a paste from outside Ductura,
 * as the editor reads it from the clipboard's MIME types and HTML trace
 * (docs/contracts/paste-source-v1.md). Closed; nothing else about the source.
 */
export const EVIDENCE_PASTE_EXTERNAL_KINDS_V4 = ["word", "web", "other"] as const;
export type EvidencePasteExternalV4 = (typeof EVIDENCE_PASTE_EXTERNAL_KINDS_V4)[number];

/** No text, title or author of the origin (D9): an id and a hash only. */
export type EvidencePasteOriginV4 = {
  kind: (typeof EVIDENCE_PASTE_ORIGIN_KINDS_V4)[number];
  refId: string;
  textSha256: string;
};

type EvidenceEventBaseV4 = Omit<EvidenceEventV2, "source">;

export type EvidenceEventV4 =
  | (EvidenceEventBaseV4 & { source: Exclude<EvidenceSourceV3, "paste"> })
  | (EvidenceEventBaseV4 & {
      source: "paste";
      pasteOrigin?: EvidencePasteOriginV4;
      pasteExternal?: EvidencePasteExternalV4;
    })
  | (EvidenceEventBaseV4 & { source: "import"; importId: string; importManifestSha256: string })
  | (EvidenceEventBaseV4 & {
      source: "ai-transfer";
      aiTransferId: string;
      aiTransferSha256: string;
    });

export type EvidenceSegmentV4 = Omit<EvidenceSegmentV2, "evidenceSchema" | "events"> & {
  evidenceSchema: typeof EVIDENCE_SEGMENT_SCHEMA_V4;
  events: EvidenceEventV4[];
};

// EVID-LEKTA-IZVOR-SRV: opt-in syntax only. Descriptors, receipts and the
// normal payload reader stay at v2–v4 until acceptance can verify the links.
export const EVIDENCE_SEGMENT_SCHEMA_V5 = "ductus-evidence-segment-v5" as const;
export const EVIDENCE_SOURCES_V5 = [...EVIDENCE_SOURCES_V4, "lekta"] as const;
export type EvidenceSourceV5 = (typeof EVIDENCE_SOURCES_V5)[number];
export const LEKTA_EVENT_TEXT_MAX = 2000;

export type LektaSuggestion = {
  suggestionId: string;
  profileId: string;
  packageVersion: string;
  ruleId: string;
  textSha256: string;
};

type LektaReplacement = EvidenceStepV2 & {
  stepType: "replace";
  slice?: { content: { type: "text"; text: string }[] };
};

export type EvidenceEventV5 =
  | EvidenceEventV4
  | (Omit<EvidenceEventBaseV4, "steps"> & {
      source: "lekta";
      lektaSuggestion: LektaSuggestion;
      steps: [LektaReplacement];
    });

export type EvidenceSegmentV5 = Omit<EvidenceSegmentV2, "evidenceSchema" | "events"> & {
  evidenceSchema: typeof EVIDENCE_SEGMENT_SCHEMA_V5;
  events: EvidenceEventV5[];
};

/** A segment of any accepted version. */
export type EvidenceSegment = EvidenceSegmentV2 | EvidenceSegmentV3 | EvidenceSegmentV4;

/** An event of a segment of any accepted version. */
export type EvidenceEvent = EvidenceSegment["events"][number];

export type EvidenceSegmentSchema = EvidenceSegment["evidenceSchema"];

/** Whether an event uses something only v4 has: the one rule for v4. */
function isV4Event(event: { source: unknown }): boolean {
  return (
    event.source === "import" ||
    event.source === "ai-transfer" ||
    Object.hasOwn(event, "pasteOrigin") ||
    Object.hasOwn(event, "pasteExternal")
  );
}

type SchemaInput = {
  source: EvidenceSourceV4;
  pasteOrigin?: EvidencePasteOriginV4;
  pasteExternal?: EvidencePasteExternalV4;
};
type SchemaInputV5 = SchemaInput | { source: "lekta" };
type SchemaWithLekta = EvidenceSegmentSchema | typeof EVIDENCE_SEGMENT_SCHEMA_V5;

/** Pick the earliest compatible schema. Old writers keep their closed return type. */
export function evidenceSchemaForEvents(events: readonly SchemaInput[]): EvidenceSegmentSchema;
export function evidenceSchemaForEvents(events: readonly SchemaInputV5[]): SchemaWithLekta;
export function evidenceSchemaForEvents(events: readonly SchemaInputV5[]): SchemaWithLekta {
  if (events.some((event) => event.source === "lekta")) return EVIDENCE_SEGMENT_SCHEMA_V5;
  if (events.some(isV4Event)) return EVIDENCE_SEGMENT_SCHEMA_V4;
  return events.some((event) => event.source === "citation-form")
    ? EVIDENCE_SEGMENT_SCHEMA_V3
    : EVIDENCE_SEGMENT_SCHEMA_V2;
}

/**
 * The schemas a segment descriptor and a receipt may name: v2, v3 and v4.
 * v4 is accepted since its descriptor and link migration
 * (20261220490000 and 20261221070000, SRV-1809): the commit RPC validates the
 * v4 descriptor as v3, checks every AI transfer link against its record in
 * the commit's transaction, and the receipt names the schema the client sent
 * (ED-D-AITRANSFER-SRV).
 */
export function isEvidenceSegmentSchema(value: unknown): value is EvidenceSegmentSchema {
  return (
    value === EVIDENCE_SEGMENT_SCHEMA_V2 ||
    value === EVIDENCE_SEGMENT_SCHEMA_V3 ||
    value === EVIDENCE_SEGMENT_SCHEMA_V4
  );
}

/**
 * Reserved once, together, before the first real evidence (D-34 and D-132;
 * DAN-453 PR 0, contract on #1091, attack plan #1258 G1 and G2). Nothing
 * here is accepted by any version: a segment that carries one of these
 * values is refused like any unknown value, and lifting a reservation needs
 * a new format version with its own vectors, so v2 and v3 keep their bytes.
 *
 * - `applied-suggestion` (D-34): text the student applied from a teacher's
 *   suggestion, carried with `suggestionId`, the id of the suggestion the
 *   server stored under the teacher's session.
 * - `own-variant` (D-132): a switch to the student's own variant of a
 *   paragraph, one event carried with `variantId`; the variant itself is a
 *   record of its own kind, `ductus-evidence-variant-v1`, never a segment.
 */
export const RESERVED_EVIDENCE_SOURCES = ["applied-suggestion", "own-variant"] as const;

/** Event fields reserved with the sources above, in the same order. */
export const RESERVED_EVIDENCE_EVENT_FIELDS = ["suggestionId", "variantId"] as const;

/** Record kinds reserved for D-132, never a segment schema. */
export const RESERVED_EVIDENCE_RECORD_SCHEMAS = ["ductus-evidence-variant-v1"] as const;

const RESERVED_SOURCES: ReadonlySet<unknown> = new Set(RESERVED_EVIDENCE_SOURCES);

export type EvidenceSegmentDigestV2 = {
  canonical: string;
  byteLength: number;
  sha256: string;
};

/**
 * Longest evidence profile id, in UTF-16 code units. One limit for the
 * segment, its descriptor and the receipt: with separate limits a segment
 * could be valid while no valid receipt can be issued for it.
 */
export const MAX_EVIDENCE_PROFILE_ID_LENGTH = 120;

const SHA256_HEX = /^[0-9a-f]{64}$/;
const WHOLE_MINUTE_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\.000Z$/;
const MAX_ID_LENGTH = 256;
const MAX_EVENTS = 5000;
/** One accepted version: its closed set of sources, and whether it permits v4 bindings. */
type SegmentVersion = { sources: ReadonlySet<string>; v4: boolean };
type VersionsBySchema = ReadonlyMap<string, SegmentVersion>;
const V2: SegmentVersion = { sources: new Set<string>(EVIDENCE_SOURCES_V2), v4: false };
const V3: SegmentVersion = { sources: new Set<string>(EVIDENCE_SOURCES_V3), v4: false };
const V4: SegmentVersion = { sources: new Set<string>(EVIDENCE_SOURCES_V4), v4: true };
const V5: SegmentVersion = { sources: new Set<string>(EVIDENCE_SOURCES_V5), v4: true };
const ONLY_V5: VersionsBySchema = new Map([[EVIDENCE_SEGMENT_SCHEMA_V5, V5]]);
const ONLY_V2: VersionsBySchema = new Map([[EVIDENCE_SEGMENT_SCHEMA_V2, V2]]);
const ANY_VERSION: VersionsBySchema = new Map([
  [EVIDENCE_SEGMENT_SCHEMA_V2, V2],
  [EVIDENCE_SEGMENT_SCHEMA_V3, V3],
  [EVIDENCE_SEGMENT_SCHEMA_V4, V4],
]);
const EDITOR_MODELS = new Set<string>(EVIDENCE_EDITOR_MODELS_V2);
const SEGMENT_KEYS = new Set([
  "evidenceSchema",
  "canonicalization",
  "hashAlgorithm",
  "documentId",
  "sessionId",
  "segmentId",
  "sequenceFrom",
  "sequenceTo",
  "observedStartedAt",
  "observedEndedAt",
  "initialDocumentHash",
  "finalDocumentHash",
  "predecessorSegmentHash",
  "events",
  "captureContext",
  "evidenceProfileId",
]);
const EVENT_KEYS = new Set([
  "sequence",
  "source",
  "steps",
  "touchedNodeIds",
  "beforeDocumentHash",
  "afterDocumentHash",
]);
const CAPTURE_CONTEXT_KEYS = new Set(["editorModel", "transactionFormat"]);
const TRANSACTION_FORMATS: ReadonlySet<unknown> = new Set(EVIDENCE_SEGMENT_TRANSACTION_FORMATS);
/** v4 event keys allowed only with one source, and required with it. */
const BINDING_KEYS_V4: ReadonlyMap<unknown, readonly string[]> = new Map([
  ["import", ["importId", "importManifestSha256"]],
  ["ai-transfer", ["aiTransferId", "aiTransferSha256"]],
]);
const PASTE_ORIGIN_KEYS = new Set(["kind", "refId", "textSha256"]);
const PASTE_ORIGIN_KINDS: ReadonlySet<unknown> = new Set(EVIDENCE_PASTE_ORIGIN_KINDS_V4);
const PASTE_EXTERNAL_KINDS: ReadonlySet<unknown> = new Set(EVIDENCE_PASTE_EXTERNAL_KINDS_V4);
/** The optional keys of a v4 `paste`; at most one of them on one event. */
const PASTE_KEYS_V4: ReadonlySet<string> = new Set(["pasteOrigin", "pasteExternal"]);
// Canonical lower-case UUID v4: the nil UUID and every other version are refused.
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function hasOnlyKeys(value: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  return Object.keys(value).every((key) => allowed.has(key));
}

// A high surrogate not followed by a low one, or a low one not after a high one.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/**
 * A profile id a segment v2 takes: not blank, at most 120 UTF-16 units, and
 * well-formed UTF-16, which canonical JSON needs (jcs.ts) (#733).
 */
export function isEvidenceProfileIdV2(value: unknown): value is string {
  return nonEmptyBounded(value, MAX_EVIDENCE_PROFILE_ID_LENGTH) && !LONE_SURROGATE.test(value);
}

function nonEmptyBounded(value: unknown, max = MAX_ID_LENGTH): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= max;
}

function isSha256(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX.test(value);
}

/**
 * The form of the two times of a segment: a whole minute in UTC, written
 * `YYYY-MM-DDTHH:mm:00.000Z`. A time with seconds or milliseconds, in another
 * zone or in another spelling is refused, never rounded: the bytes are
 * addressed by their hash, so the server cannot change them.
 */
export function isEvidenceMinuteV2(value: unknown): value is string {
  if (typeof value !== "string" || !WHOLE_MINUTE_UTC.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/**
 * The steps of one event are read with the closed format, and the answer is
 * yes or no: the text formats by the document's reader, the spreadsheet and
 * slides formats by their own. The parser builds a clean copy; it is never
 * used, since the hash is over the bytes that were sent and a cleaned copy is
 * not what was sent.
 */
function areSteps(
  value: unknown,
  format: EvidenceSegmentTransactionFormat,
): value is EvidenceStepV2[] {
  if (format === EVIDENCE_SHEET_TRANSACTION_FORMAT_V1) return parseSheetSteps(value).ok;
  if (format === EVIDENCE_SLIDE_TRANSACTION_FORMAT_V1) return parseSlideSteps(value).ok;
  return parseEditSteps(format, value).ok;
}

function isSortedUniqueStrings(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  let previous: string | null = null;
  for (const item of value) {
    if (!nonEmptyBounded(item)) return false;
    if (previous !== null && item <= previous) return false;
    previous = item;
  }
  return true;
}

function isUuidV4(value: unknown): value is string {
  return typeof value === "string" && UUID_V4.test(value);
}

function isPasteOrigin(value: unknown): value is EvidencePasteOriginV4 {
  return (
    isPlainObject(value) &&
    hasOnlyKeys(value, PASTE_ORIGIN_KEYS) &&
    PASTE_ORIGIN_KINDS.has(value.kind) &&
    isUuidV4(value.refId) &&
    isSha256(value.textSha256)
  );
}

/**
 * The keys of an event: those of v2, and in v4 also the keys of its own
 * source. A key that belongs to another source is unknown here.
 */
function hasEventKeys(value: Record<string, unknown>, version: SegmentVersion): boolean {
  const own = version.v4 ? BINDING_KEYS_V4.get(value.source) : undefined;
  return Object.keys(value).every(
    (key) =>
      EVENT_KEYS.has(key) ||
      (version === V5 && value.source === "lekta" && key === "lektaSuggestion") ||
      (version.v4 && PASTE_KEYS_V4.has(key) && value.source === "paste") ||
      own?.includes(key) === true,
  );
}

/** The keys v4 requires with a source, in the form it requires. */
function hasV4Fields(value: Record<string, unknown>): boolean {
  if (value.source === "import") {
    return isUuidV4(value.importId) && isSha256(value.importManifestSha256);
  }
  if (value.source === "ai-transfer") {
    return isUuidV4(value.aiTransferId) && isSha256(value.aiTransferSha256);
  }
  const origin = Object.hasOwn(value, "pasteOrigin");
  const external = Object.hasOwn(value, "pasteExternal");
  // A paste came from one place: a known origin or the outside, never both.
  if (origin && external) return false;
  if (external) return PASTE_EXTERNAL_KINDS.has(value.pasteExternal);
  return !origin || isPasteOrigin(value.pasteOrigin);
}

const LEKTA_KEYS = new Set(["suggestionId", "profileId", "packageVersion", "ruleId", "textSha256"]);

function isLektaSuggestion(value: unknown): value is LektaSuggestion {
  return (
    isPlainObject(value) &&
    hasOnlyKeys(value, LEKTA_KEYS) &&
    isUuidV4(value.suggestionId) &&
    typeof value.profileId === "string" &&
    value.profileId.length <= 120 &&
    /^[a-z0-9]+(-[a-z0-9]+)*$/.test(value.profileId) &&
    typeof value.packageVersion === "string" &&
    value.packageVersion.length <= 40 &&
    /^\d+\.\d+\.\d+$/.test(value.packageVersion) &&
    typeof value.ruleId === "string" &&
    /^[a-z0-9][a-z0-9._-]{0,127}$/.test(value.ruleId) &&
    isSha256(value.textSha256)
  );
}

// After the format-specific reader: only a closed slice of inline text or
// a plain deletion. A range crossing a block boundary in the old document
// cannot be excluded from positions alone. The writer must check that range.
function isLektaReplacement(steps: EvidenceStepV2[]): steps is [LektaReplacement] {
  const step = steps[0];
  if (
    steps.length !== 1 ||
    step?.stepType !== "replace" ||
    step.structure ||
    typeof step.from !== "number" ||
    step.from < 1
  )
    return false;
  const slice = step.slice;
  if (slice === undefined) return true;
  if (!isPlainObject(slice) || slice.openStart || slice.openEnd || !Array.isArray(slice.content))
    return false;
  let length = 0;
  for (const part of slice.content) {
    if (!isPlainObject(part) || part.type !== "text" || typeof part.text !== "string") return false;
    length += part.text.length;
    if (length > LEKTA_EVENT_TEXT_MAX) return false;
  }
  return length > 0;
}

function isEvent(
  value: unknown,
  expectedSequence: number,
  version: SegmentVersion,
  format: EvidenceSegmentTransactionFormat,
): value is EvidenceEventV5 {
  if (!isPlainObject(value) || !hasEventKeys(value, version)) return false;
  if (
    value.sequence !== expectedSequence ||
    typeof value.source !== "string" ||
    // Before the closed set, so that a version that took a reserved source
    // into its set by mistake still refuses it (D-34, D-132).
    RESERVED_SOURCES.has(value.source) ||
    !version.sources.has(value.source) ||
    (version.v4 && !hasV4Fields(value)) ||
    !areSteps(value.steps, format) ||
    !isSha256(value.beforeDocumentHash) ||
    !isSha256(value.afterDocumentHash)
  ) {
    return false;
  }
  if (value.touchedNodeIds !== undefined && !isSortedUniqueStrings(value.touchedNodeIds)) {
    return false;
  }
  if (value.source === "lekta") {
    return (
      isLektaSuggestion(value.lektaSuggestion) &&
      (value.touchedNodeIds === undefined || value.touchedNodeIds.length === 1) &&
      isLektaReplacement(value.steps)
    );
  }
  return true;
}

/**
 * Never throws: a hostile object (a Proxy or a getter that throws when read)
 * is not a segment, and the answer is false like for any other refusal.
 */
export function isEvidenceSegmentV2(value: unknown): value is EvidenceSegmentV2 {
  try {
    return isSegmentUnguarded(value, ONLY_V2);
  } catch {
    return false;
  }
}

/**
 * A segment of v2, v3 or v4: each version with its own closed set of sources
 * (and in v4 its own event keys) and every other rule shared. Never throws,
 * like `isEvidenceSegmentV2`. This is the one check the client (before it
 * sends) and the server (before it accepts) both use, through
 * `verifyCanonicalEvidencePayloadV2`.
 */
export function isEvidenceSegment(value: unknown): value is EvidenceSegment {
  try {
    return isSegmentUnguarded(value, ANY_VERSION);
  } catch {
    return false;
  }
}

/** Local v5 syntax check only. No claim about profile, text hash or prior acceptances. */
export function isEvidenceSegmentV5(value: unknown): value is EvidenceSegmentV5 {
  try {
    return isSegmentUnguarded(value, ONLY_V5);
  } catch {
    return false;
  }
}

function isSegmentUnguarded(value: unknown, schemas: VersionsBySchema): boolean {
  if (!isPlainObject(value) || !hasOnlyKeys(value, SEGMENT_KEYS)) return false;
  const version =
    typeof value.evidenceSchema === "string" ? schemas.get(value.evidenceSchema) : undefined;

  if (
    version === undefined ||
    value.canonicalization !== EVIDENCE_CANONICALIZATION_V2 ||
    value.hashAlgorithm !== EVIDENCE_HASH_ALGORITHM_V2 ||
    !nonEmptyBounded(value.documentId) ||
    !nonEmptyBounded(value.sessionId) ||
    !nonEmptyBounded(value.segmentId) ||
    !isEvidenceProfileIdV2(value.evidenceProfileId) ||
    !Number.isSafeInteger(value.sequenceFrom) ||
    Number(value.sequenceFrom) < 1 ||
    !Number.isSafeInteger(value.sequenceTo) ||
    !isEvidenceMinuteV2(value.observedStartedAt) ||
    !isEvidenceMinuteV2(value.observedEndedAt) ||
    Date.parse(value.observedEndedAt) < Date.parse(value.observedStartedAt) ||
    !isSha256(value.initialDocumentHash) ||
    !isSha256(value.finalDocumentHash) ||
    !(value.predecessorSegmentHash === null || isSha256(value.predecessorSegmentHash)) ||
    !Array.isArray(value.events) ||
    value.events.length < 1 ||
    value.events.length > MAX_EVENTS ||
    !isPlainObject(value.captureContext) ||
    !hasOnlyKeys(value.captureContext, CAPTURE_CONTEXT_KEYS) ||
    typeof value.captureContext.editorModel !== "string" ||
    !EDITOR_MODELS.has(value.captureContext.editorModel) ||
    !TRANSACTION_FORMATS.has(value.captureContext.transactionFormat)
  ) {
    return false;
  }
  const format = value.captureContext.transactionFormat as EvidenceSegmentTransactionFormat;

  const sequenceFrom = Number(value.sequenceFrom);
  const sequenceTo = Number(value.sequenceTo);
  // Counted as to - from, which is exact for safe integers: from + count - 1
  // can round in a double and pass a segment with more events than its range.
  // With it every from + index below is at most sequenceTo, so exact too.
  if (sequenceTo - sequenceFrom !== value.events.length - 1) return false;

  let previousAfter = value.initialDocumentHash;

  for (let index = 0; index < value.events.length; index++) {
    const event = value.events[index];
    if (
      !isEvent(event, sequenceFrom + index, version, format) ||
      event.beforeDocumentHash !== previousAfter
    ) {
      return false;
    }
    previousAfter = event.afterDocumentHash;
  }

  if (previousAfter !== value.finalDocumentHash) return false;
  // A v4 header around content an older version can carry is refused, so the
  // same content never has two schemas (and two hashes).
  if (version === V4 && !value.events.some(isV4Event)) return false;
  if (version === V5 && !value.events.some((event) => event.source === "lekta")) return false;

  try {
    canonicalizeJcs(value);
    return true;
  } catch {
    return false;
  }
}

export function assertEvidenceSegmentV2(value: unknown): asserts value is EvidenceSegmentV2 {
  if (!isEvidenceSegmentV2(value)) {
    throw new Error("evidence-v2: invalid segment");
  }
}

export function canonicalEvidenceSegmentV2(segment: EvidenceSegmentV2): string {
  assertEvidenceSegmentV2(segment);
  return canonicalizeJcs(segment);
}

export async function digestEvidenceSegmentV2(
  segment: EvidenceSegmentV2,
): Promise<EvidenceSegmentDigestV2> {
  return digestOf(canonicalEvidenceSegmentV2(segment));
}

export function assertEvidenceSegment(value: unknown): asserts value is EvidenceSegment {
  if (!isEvidenceSegment(value)) {
    throw new Error("evidence-v2: invalid segment");
  }
}

export function canonicalEvidenceSegment(segment: EvidenceSegment): string {
  assertEvidenceSegment(segment);
  return canonicalizeJcs(segment);
}

export async function digestEvidenceSegment(
  segment: EvidenceSegment,
): Promise<EvidenceSegmentDigestV2> {
  return digestOf(canonicalEvidenceSegment(segment));
}

async function digestOf(canonical: string): Promise<EvidenceSegmentDigestV2> {
  return {
    canonical,
    byteLength: new TextEncoder().encode(canonical).byteLength,
    sha256: await sha256WebCrypto(canonical),
  };
}
