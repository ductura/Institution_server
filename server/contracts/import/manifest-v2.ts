/**
 * Import manifest `ductus-import-manifest-v2` (ADR docs/adr/import-manifest-v2.md;
 * F4-PM2-R18 step 1 and UVOZ-DOCX-FUSNOTE-SRV, Daniel's decision of 30. 11.
 * 2026). An additive schema beside v1: `ductus-import-manifest-v1`, its
 * reader and its golden vectors stay as they are, and no v1 manifest is ever
 * rewritten.
 *
 * Against v1: `fileFormat` may also be `odt`; `traces` is required for every
 * format (empty allowed); `contentSchemaVersion` names the document version
 * whose JCS `contentSha256` hashes (4 or 5 for DOCX, 2 for PDF, 2 or 5 for ODT);
 * and a DOCX or an ODT v5 manifest carries `omitted`, what the reader left out,
 * as `{omittedKind, count}` (kind and number only, never text, author, date
 * or file name; D-198 t. 5, D-292). The v2 readers of PDF and ODT count nothing
 * omitted, so their manifest has no `omitted` key at all.
 */
import { Type, type Static } from "@sinclair/typebox";

import { isImportRawByteLength, MAX_IMPORT_RAW_BYTES } from "./limits.ts";
import {
  ImportTraceV1,
  IMPORT_KINDS_V1,
  IMPORT_MANIFEST_REJECT_CODES,
  IMPORT_TRACE_KINDS_V1,
  MAX_IMPORT_DOCUMENT_ID_LENGTH,
  SHA256_HEX_PATTERN,
  UUID_V4_PATTERN,
} from "./manifest.ts";

export const IMPORT_MANIFEST_SCHEMA_V2 = "ductus-import-manifest-v2";
export const IMPORT_FILE_FORMATS_V2 = Object.freeze(["docx", "pdf", "odt"] as const);
/**
 * What a DOCX reader leaves out of the content, in the one order a manifest
 * lists them (code unit order, as JCS). `field` is a field whose code is left
 * out (its stored result stays as text); `footnote` a footnote the content
 * cannot hold (in a heading or a table cell, empty or too long); `table` a
 * table read as paragraphs because document v4 cannot hold its layout.
 */
export const IMPORT_OMITTED_KINDS_V2 = Object.freeze([
  "comment",
  "endnote",
  "equation",
  "field",
  "footnote",
  "headerFooter",
  "image",
  "table",
  "textBox",
] as const);
/** The document versions whose JCS `contentSha256` may hash, per format; a file read with its lists is v5. */
export const IMPORT_CONTENT_SCHEMA_VERSIONS_V2 = Object.freeze({
  docx: Object.freeze([4, 5] as const),
  pdf: Object.freeze([2] as const),
  odt: Object.freeze([2, 5] as const),
});

export type ImportFileFormatV2 = (typeof IMPORT_FILE_FORMATS_V2)[number];
export type ImportOmittedKindV2 = (typeof IMPORT_OMITTED_KINDS_V2)[number];

const WHOLE_MINUTE_PATTERN = "^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:00\\.000Z$";
const literals = <T extends string>(values: readonly T[]) =>
  Type.Union(values.map((value) => Type.Literal(value)));

export const ImportOmittedV2 = Type.Object(
  {
    omittedKind: literals(IMPORT_OMITTED_KINDS_V2),
    count: Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }),
  },
  { additionalProperties: false },
);
export type ImportOmittedV2 = Static<typeof ImportOmittedV2>;

const common = {
  manifestSchema: Type.Literal(IMPORT_MANIFEST_SCHEMA_V2),
  importId: Type.String({ pattern: UUID_V4_PATTERN }),
  documentId: Type.String({ minLength: 1, maxLength: MAX_IMPORT_DOCUMENT_ID_LENGTH }),
  rawSha256: Type.String({ pattern: SHA256_HEX_PATTERN }),
  rawByteLength: Type.Integer({ minimum: 1, maximum: MAX_IMPORT_RAW_BYTES }),
  contentSha256: Type.String({ pattern: SHA256_HEX_PATTERN }),
  traces: Type.Array(ImportTraceV1, { maxItems: IMPORT_TRACE_KINDS_V1.length }),
};
const omitted = Type.Array(ImportOmittedV2, { maxItems: IMPORT_OMITTED_KINDS_V2.length });
const docx = {
  ...common,
  fileFormat: Type.Literal("docx"),
  contentSchemaVersion: Type.Union([Type.Literal(4), Type.Literal(5)]),
  omitted,
};

/**
 * The closed manifest v2: a DOCX upload, a DOCX cloud version (the only one
 * with `savedAt`), a PDF upload and an ODT upload (v2 or v5). Rules a schema cannot say
 * (list order, a real minute, no lone surrogate) are in {@link parseImportManifestV2}.
 */
export const ImportManifestV2 = Type.Union([
  Type.Object(
    { ...docx, importKind: Type.Literal("file-upload") },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...docx,
      importKind: Type.Literal("cloud-version"),
      savedAt: Type.Optional(Type.String({ pattern: WHOLE_MINUTE_PATTERN })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      ...common,
      importKind: Type.Literal("file-upload"),
      fileFormat: Type.Literal("odt"),
      contentSchemaVersion: Type.Literal(5),
      omitted,
    },
    { additionalProperties: false },
  ),
  ...(["pdf", "odt"] as const).map((format) =>
    Type.Object(
      {
        ...common,
        importKind: Type.Literal("file-upload"),
        fileFormat: Type.Literal(format),
        contentSchemaVersion: Type.Literal(2),
      },
      { additionalProperties: false },
    ),
  ),
]);
export type ImportManifestV2 = Readonly<Static<typeof ImportManifestV2>>;

/** What the server recomputed from the received file and content (B3). */
export type ImportRecomputedV2 = Readonly<{
  rawSha256: string;
  rawByteLength: number;
  contentSha256: string;
  traces: readonly ImportTraceV1[];
  omitted?: readonly ImportOmittedV2[];
}>;

/** The v1 codes and one more: the omitted list differs from the recomputed one. */
export const IMPORT_MANIFEST_V2_REJECT_CODES = Object.freeze([
  ...IMPORT_MANIFEST_REJECT_CODES,
  "OMITTED_MISMATCH",
] as const);
export type ImportManifestV2RejectCode = (typeof IMPORT_MANIFEST_V2_REJECT_CODES)[number];

export type ImportManifestV2Result =
  { ok: true; manifest: ImportManifestV2 } | { ok: false; code: ImportManifestV2RejectCode };

const INVALID: ImportManifestV2Result = { ok: false, code: "MANIFEST_INVALID" };
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u;
const KEY_ORDER = [
  "manifestSchema",
  "importId",
  "documentId",
  "importKind",
  "fileFormat",
  "contentSchemaVersion",
  "rawSha256",
  "rawByteLength",
  "contentSha256",
  "traces",
  "omitted",
  "savedAt",
] as const;
const REQUIRED_KEYS = KEY_ORDER.slice(0, 10);
const UUID_V4 = new RegExp(UUID_V4_PATTERN, "u");
const SHA256_HEX = new RegExp(SHA256_HEX_PATTERN, "u");
const WHOLE_MINUTE = new RegExp(WHOLE_MINUTE_PATTERN, "u");

function isPlain(value: unknown, array: boolean): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value) !== array) return false;
  const prototype = Object.getPrototypeOf(value);
  return array
    ? prototype === Array.prototype
    : prototype === Object.prototype || prototype === null;
}

const isString = (value: unknown, pattern: RegExp): value is string =>
  typeof value === "string" && pattern.test(value);

function isWholeMinute(value: unknown): boolean {
  if (!isString(value, WHOLE_MINUTE)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value;
}

function isDocumentId(value: unknown): boolean {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    value.length <= MAX_IMPORT_DOCUMENT_ID_LENGTH &&
    !LONE_SURROGATE.test(value)
  );
}

/** A list of closed `{<kindKey>, count}` objects, each kind once, in `kinds` order, count ≥ 1. */
function isCountList(value: unknown, kindKey: string, kinds: readonly string[]): boolean {
  if (!isPlain(value, true) || (value as unknown[]).length > kinds.length) return false;
  let last = -1;
  for (const item of value as Record<string, unknown>[]) {
    if (!isPlain(item, false)) return false;
    const keys = Object.keys(item);
    if (keys.length !== 2 || !keys.every((key) => key === kindKey || key === "count")) return false;
    const rank = kinds.indexOf(item[kindKey] as string);
    if (rank <= last || !Number.isSafeInteger(item.count) || (item.count as number) < 1)
      return false;
    last = rank;
  }
  return true;
}

function isManifest(v: Record<string, unknown>): boolean {
  const keys = Object.keys(v);
  if (!keys.every((key) => (KEY_ORDER as readonly string[]).includes(key))) return false;
  if (!REQUIRED_KEYS.every((key) => Object.hasOwn(v, key))) return false;
  if (
    v.manifestSchema !== IMPORT_MANIFEST_SCHEMA_V2 ||
    !isString(v.importId, UUID_V4) ||
    !isDocumentId(v.documentId) ||
    !isString(v.rawSha256, SHA256_HEX) ||
    !isImportRawByteLength(v.rawByteLength) ||
    !isString(v.contentSha256, SHA256_HEX) ||
    !(IMPORT_FILE_FORMATS_V2 as readonly unknown[]).includes(v.fileFormat) ||
    !(IMPORT_KINDS_V1 as readonly unknown[]).includes(v.importKind)
  )
    return false;
  const format = v.fileFormat as ImportFileFormatV2;
  const docx = format === "docx";
  const versions: readonly unknown[] = IMPORT_CONTENT_SCHEMA_VERSIONS_V2[format];
  if (!versions.includes(v.contentSchemaVersion)) return false;
  // cloud-version is docx only.
  if (v.importKind === "cloud-version" && !docx) return false;
  if (!isCountList(v.traces, "traceKind", IMPORT_TRACE_KINDS_V1)) return false;
  // docx and odt v5: omitted required, even when empty; a v2 content: no omitted key at all.
  if (
    v.contentSchemaVersion !== 2
      ? !isCountList(v.omitted, "omittedKind", IMPORT_OMITTED_KINDS_V2)
      : Object.hasOwn(v, "omitted")
  )
    return false;
  if (
    Object.hasOwn(v, "savedAt") &&
    (v.importKind !== "cloud-version" || !isWholeMinute(v.savedAt))
  )
    return false;
  return true;
}

const freezeList = (list: readonly Record<string, unknown>[], kindKey: string) =>
  Object.freeze(list.map((item) => Object.freeze({ [kindKey]: item[kindKey], count: item.count })));

/** Reads one parsed value with the closed format and returns a clean, frozen copy. */
export function parseImportManifestV2(value: unknown): ImportManifestV2Result {
  if (!isPlain(value, false) || !isManifest(value as Record<string, unknown>)) return INVALID;
  const v = value as Record<string, unknown>;
  const copy: Record<string, unknown> = {};
  for (const key of KEY_ORDER) {
    if (!Object.hasOwn(v, key)) continue;
    if (key === "traces")
      copy[key] = freezeList(v.traces as Record<string, unknown>[], "traceKind");
    else if (key === "omitted")
      copy[key] = freezeList(v.omitted as Record<string, unknown>[], "omittedKind");
    else copy[key] = v[key];
  }
  return { ok: true, manifest: Object.freeze(copy) as unknown as ImportManifestV2 };
}

/** RFC 8785 (JCS) for the values a manifest can hold, as for v1. */
function jcs(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  if (Array.isArray(value)) return `[${value.map(jcs).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${jcs((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  throw new TypeError("import manifest: value outside the manifest shape");
}

/** The canonical text whose SHA-256 is `manifestSha256`. */
export function canonicalImportManifestV2(manifest: ImportManifestV2): string {
  return jcs(manifest);
}

/**
 * Reads manifest text: valid by {@link parseImportManifestV2} and exactly its
 * JCS text. Another key order, whitespace or spelling is refused (B-8).
 */
export function parseImportManifestV2Text(text: string): ImportManifestV2Result {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return INVALID;
  }
  const parsed = parseImportManifestV2(value);
  if (!parsed.ok) return parsed;
  return canonicalImportManifestV2(parsed.manifest) === text
    ? parsed
    : { ok: false, code: "MANIFEST_NOT_CANONICAL" };
}

/**
 * B3: both hashes, the length, the traces and the omitted list where there is one are
 * recomputed from the received bytes; the first difference, in this fixed
 * order, names the code.
 */
export function checkImportManifestV2(
  manifest: ImportManifestV2,
  recomputed: ImportRecomputedV2,
): ImportManifestV2Result {
  if (manifest.rawSha256 !== recomputed.rawSha256)
    return { ok: false, code: "RAW_SHA256_MISMATCH" };
  if (manifest.rawByteLength !== recomputed.rawByteLength)
    return { ok: false, code: "RAW_BYTE_LENGTH_MISMATCH" };
  if (manifest.contentSha256 !== recomputed.contentSha256)
    return { ok: false, code: "CONTENT_SHA256_MISMATCH" };
  if (jcs(manifest.traces) !== jcs(recomputed.traces))
    return { ok: false, code: "TRACES_MISMATCH" };
  const declared = "omitted" in manifest ? jcs(manifest.omitted) : null;
  const actual = recomputed.omitted === undefined ? null : jcs(recomputed.omitted);
  if (declared !== actual) return { ok: false, code: "OMITTED_MISMATCH" };
  return { ok: true, manifest };
}
