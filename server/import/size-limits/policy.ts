/**
 * Size limits of an import per faculty and work type (UVOZ-VECI-PROJEKTNI-SRV).
 *
 * Two kinds: a document (DOCX, PDF, ODT) and an image (PNG, JPEG). Each has a
 * ceiling: the most the contract and the database take today (2 MiB for a
 * document, D-291/B-8; 5 MiB for an image, SRV-10B). A faculty may set its own
 * limit per kind and per work type in `config/faculties/<slug>/import-limits.json`
 * (format `ductura-faculty-import-limits-v1`). The limit in force is the work
 * type's value, else the faculty's default, else the ceiling, and never above
 * the ceiling. A value above the ceiling is kept as configured and reported as
 * `capped`, so a higher limit for project works takes effect by itself once the
 * ceiling is raised (contract and migration, a separate step), and nothing is
 * cut without a trace. Pure: no I/O; the file is read by the HTTP edge.
 */
import { MAX_IMPORT_RAW_BYTES } from "../../contracts/index.ts";

export const IMPORT_SIZE_SETTING_FORMAT = "ductura-faculty-import-limits-v1";
export const IMPORT_SIZE_SETTING_FILE = "import-limits.json";
/** The configuration file itself: a small JSON, never more. */
export const IMPORT_SIZE_SETTING_MAX_BYTES = 4096;
/** The largest value a faculty may write (64 MiB); the ceiling still bounds it. */
export const IMPORT_SIZE_SETTING_MAX_VALUE = 64 * 1024 * 1024;

export const IMPORT_SIZE_KINDS = ["document", "image"] as const;
export type ImportSizeKind = (typeof IMPORT_SIZE_KINDS)[number];

/** The image ceiling of work.attachments.post and collaboration.work_attachment (5 MiB). */
export const MAX_IMPORT_IMAGE_BYTES = 5 * 1024 * 1024;

/** What the contract and the database take today, per kind. */
export const IMPORT_SIZE_CEILINGS: Readonly<Record<ImportSizeKind, number>> = Object.freeze({
  document: MAX_IMPORT_RAW_BYTES,
  image: MAX_IMPORT_IMAGE_BYTES,
});

/** The work types of an assignment, in the contract's fixed order. */
export const IMPORT_SIZE_WORK_TYPES = [
  "short_paper",
  "essay",
  "seminar_paper",
  "bachelor_thesis",
  "master_thesis",
  "specialist_thesis",
  "doctoral_thesis",
] as const;
export type ImportSizeWorkType = (typeof IMPORT_SIZE_WORK_TYPES)[number];

export type ImportSizeKindSetting = {
  readonly defaultBytes: number | null;
  readonly byWorkType: Readonly<Partial<Record<ImportSizeWorkType, number>>>;
};
export type ImportSizeSetting = Readonly<Record<ImportSizeKind, ImportSizeKindSetting>>;

const NOTHING: ImportSizeKindSetting = Object.freeze({
  defaultBytes: null,
  byWorkType: Object.freeze({}),
});
/** Nothing set: every limit is the ceiling. The default for every faculty. */
export const IMPORT_SIZE_SETTING_NONE: ImportSizeSetting = Object.freeze({
  document: NOTHING,
  image: NOTHING,
});

export type ImportSizeLimit = {
  readonly kind: ImportSizeKind;
  /** The limit in force: at most the ceiling. */
  readonly maxBytes: number;
  readonly ceilingBytes: number;
  /** The faculty's value as written, or null when it set none for this case. */
  readonly configuredBytes: number | null;
  readonly source: "work_type" | "faculty" | "ceiling";
  /** The configured value is above the ceiling, so the ceiling holds for now. */
  readonly capped: boolean;
};

export type ImportSizeCheck =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: "FILE_TOO_LARGE";
      readonly byteLength: number;
      readonly maxBytes: number;
    };

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  if (Object.getOwnPropertySymbols(value).length > 0) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

const isBytes = (value: unknown): value is number =>
  Number.isSafeInteger(value) &&
  (value as number) >= 1 &&
  (value as number) <= IMPORT_SIZE_SETTING_MAX_VALUE;

const isWorkType = (value: string): value is ImportSizeWorkType =>
  (IMPORT_SIZE_WORK_TYPES as readonly string[]).includes(value);

function hasExactly(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const own = Object.keys(value).sort();
  const wanted = [...keys].sort();
  return own.length === wanted.length && own.every((key, at) => key === wanted[at]);
}

function readKind(value: unknown): ImportSizeKindSetting | null {
  if (!isPlainObject(value) || !hasExactly(value, ["byWorkType", "defaultBytes"])) return null;
  const { defaultBytes, byWorkType } = value;
  if (defaultBytes !== null && !isBytes(defaultBytes)) return null;
  if (!isPlainObject(byWorkType)) return null;
  const types: Partial<Record<ImportSizeWorkType, number>> = {};
  for (const [key, bytes] of Object.entries(byWorkType)) {
    if (!isWorkType(key) || !isBytes(bytes)) return null;
    types[key] = bytes;
  }
  return Object.freeze({ defaultBytes, byWorkType: Object.freeze(types) });
}

/**
 * The setting from a parsed configuration value. Anything unexpected (another
 * format, a missing or extra key, an unknown work type, a value that is not a
 * whole number from 1 to 64 MiB) sets nothing, so every limit is the ceiling.
 */
export function readImportSizeSetting(value: unknown): ImportSizeSetting {
  if (!isPlainObject(value) || !hasExactly(value, ["document", "format", "image"])) {
    return IMPORT_SIZE_SETTING_NONE;
  }
  if (value.format !== IMPORT_SIZE_SETTING_FORMAT) return IMPORT_SIZE_SETTING_NONE;
  const document = readKind(value.document);
  const image = readKind(value.image);
  if (document === null || image === null) return IMPORT_SIZE_SETTING_NONE;
  return Object.freeze({ document, image });
}

/** The limit in force for one kind and the work type of the assignment (null when unknown). */
export function resolveImportSizeLimit(
  setting: ImportSizeSetting,
  kind: ImportSizeKind,
  workType: string | null,
): ImportSizeLimit {
  const ceilingBytes = IMPORT_SIZE_CEILINGS[kind];
  const of = setting[kind];
  const byType = workType !== null && isWorkType(workType) ? of.byWorkType[workType] : undefined;
  const configuredBytes = byType ?? of.defaultBytes;
  const source =
    byType !== undefined ? "work_type" : of.defaultBytes !== null ? "faculty" : "ceiling";
  const capped = configuredBytes !== null && configuredBytes > ceilingBytes;
  return Object.freeze({
    kind,
    maxBytes: configuredBytes === null ? ceilingBytes : Math.min(configuredBytes, ceilingBytes),
    ceilingBytes,
    configuredBytes,
    source,
    capped,
  });
}

/** The ceiling of a kind, as a limit: what holds when nothing is configured. */
export function ceilingImportSizeLimit(kind: ImportSizeKind): ImportSizeLimit {
  return resolveImportSizeLimit(IMPORT_SIZE_SETTING_NONE, kind, null);
}

/** Whether a file of `byteLength` bytes fits the limit; exactly the limit fits. */
export function checkImportSize(byteLength: number, limit: ImportSizeLimit): ImportSizeCheck {
  if (byteLength <= limit.maxBytes) return { ok: true };
  return { ok: false, code: "FILE_TOO_LARGE", byteLength, maxBytes: limit.maxBytes };
}
