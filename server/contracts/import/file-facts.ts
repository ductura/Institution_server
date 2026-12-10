/**
 * Facts the imported file states about itself (PROC-META-SRV cinjenice-metapodataka-uvoza,
 * Daniel 8. 12. 2026., c.7529298726; Ustav v1.13 C-14 t. 1, C-45, N-1). A closed record,
 * kept apart from the import manifest: the manifest (v1 and v2) and its three hashes stay
 * exactly as they are, so M1 and M16 still refuse every key of this record there.
 *
 * Only technical facts, exactly the list of the order: the time of creation and of the last
 * change, the total editing time and the number of revisions the file states (DOCX
 * docProps/app.xml TotalTime and Revision; ODT meta:editing-duration and meta:editing-cycles),
 * the name and version of the program (Application and AppVersion; meta:generator), the number
 * of tracked changes recorded and the number of distinct rsid marks, as numbers. Never a
 * person's name (dc:creator, cp:lastModifiedBy, w:author, meta:initial-creator), an e-mail,
 * the file name or an rsid value. The program is one of a closed list of names or "other",
 * so a name typed into the program field never passes (C-12, C-13).
 *
 * Every fact is what the file says: it may be wrong or altered (C-45). It is never read as
 * proof of a tool or of authorship (N-1, C-9), never scored, compared to a threshold,
 * coloured or turned into a percentage or a mark of suspicion (C-6 to C-8).
 */
import { Type, type Static } from "@sinclair/typebox";

const END = "(?![\\s\\S])";

/** The program names a fact may carry; anything else the file states is "other". */
export const IMPORT_FILE_FACT_APPLICATIONS = [
  "Microsoft Word",
  "LibreOffice",
  "Apache OpenOffice",
  "ONLYOFFICE",
  "WPS Office",
  "Apple Pages",
  "Google Docs",
  "other",
] as const;
export type ImportFileFactApplication = (typeof IMPORT_FILE_FACT_APPLICATIONS)[number];

/** Largest count kept; a file stating more gets null for that fact. */
export const MAX_IMPORT_FILE_FACT_COUNT = 1_000_000_000;
/** Largest editing time kept, in minutes (100 years); more is null. */
export const MAX_IMPORT_FILE_FACT_MINUTES = 52_560_000;

/**
 * A time as the file states it, to the minute: UTC with "Z" when the file gave a zone or an
 * offset, without a zone when it gave none (ODT usually writes local time).
 */
const FILE_STATED_TIME = `^(?:19|2[0-9])[0-9]{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12][0-9]|3[01])T(?:[01][0-9]|2[0-3]):[0-5][0-9]Z?${END}`;
const APPLICATION_VERSION = `^[0-9]{1,6}(?:\\.[0-9]{1,6}){0,3}${END}`;
export const FileStatedTime = Type.String({ pattern: FILE_STATED_TIME });
const Count = Type.Integer({ minimum: 0, maximum: MAX_IMPORT_FILE_FACT_COUNT });
const nullable = <T extends Parameters<typeof Type.Union>[0][number]>(schema: T) =>
  Type.Union([schema, Type.Null()]);

export const ImportFileFactsV1 = Type.Object(
  {
    createdAt: nullable(FileStatedTime),
    modifiedAt: nullable(FileStatedTime),
    editingMinutes: nullable(Type.Integer({ minimum: 0, maximum: MAX_IMPORT_FILE_FACT_MINUTES })),
    revisionCount: nullable(Count),
    application: nullable(
      Type.Union(IMPORT_FILE_FACT_APPLICATIONS.map((name) => Type.Literal(name))),
    ),
    applicationVersion: nullable(Type.String({ pattern: APPLICATION_VERSION })),
    trackedChangeCount: nullable(Count),
    /** DOCX only: the number of distinct rsid values, never a value. ODT has none (null). */
    rsidCount: nullable(Count),
  },
  { additionalProperties: false },
);
export type ImportFileFactsV1 = Static<typeof ImportFileFactsV1>;

/** The keys of the record, in order; the closed set M1/M16 refuse in the manifest. */
export const IMPORT_FILE_FACT_KEYS = Object.keys(
  ImportFileFactsV1.properties,
) as readonly (keyof ImportFileFactsV1)[];

const TIME = new RegExp(FILE_STATED_TIME, "u");
const VERSION = new RegExp(APPLICATION_VERSION, "u");
const isCount = (value: unknown, max: number) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
const CHECKS: Readonly<Record<keyof ImportFileFactsV1, (value: unknown) => boolean>> = {
  createdAt: (value) => typeof value === "string" && TIME.test(value),
  modifiedAt: (value) => typeof value === "string" && TIME.test(value),
  editingMinutes: (value) => isCount(value, MAX_IMPORT_FILE_FACT_MINUTES),
  revisionCount: (value) => isCount(value, MAX_IMPORT_FILE_FACT_COUNT),
  application: (value) => (IMPORT_FILE_FACT_APPLICATIONS as readonly unknown[]).includes(value),
  applicationVersion: (value) => typeof value === "string" && VERSION.test(value),
  trackedChangeCount: (value) => isCount(value, MAX_IMPORT_FILE_FACT_COUNT),
  rsidCount: (value) => isCount(value, MAX_IMPORT_FILE_FACT_COUNT),
};

/**
 * True only for a record exactly of this contract: a plain object with exactly the eight
 * own keys, each null or valid. The same rule as the schema (a test holds them equal);
 * contracts import nothing but the schema library, so it is written out here.
 */
export function isImportFileFactsV1(value: unknown): value is ImportFileFactsV1 {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  if (Object.getPrototypeOf(value) !== Object.prototype) return false;
  const keys = Object.keys(value);
  if (keys.length !== IMPORT_FILE_FACT_KEYS.length) return false;
  const record = value as Record<string, unknown>;
  return IMPORT_FILE_FACT_KEYS.every(
    (key) =>
      Object.prototype.hasOwnProperty.call(record, key) &&
      (record[key] === null || CHECKS[key](record[key])),
  );
}
