// TEH-151: a check of a ZIP package the server keeps and hands on but never opens (a research
// attachment, a file of the weekly plan). It reads only the central directory: how many entries
// there are, how large they are unpacked by their own declaration, and the names that say which
// kind of package it is. It is more tolerant than the reader of an import (docx/zip.ts): a file
// name in an old code page or an extra field is no danger to a file that is only stored. Nothing
// is unpacked here, so a false declaration is not found; the import reader checks that itself.
import type { ImportReadRejectCode } from "../../contracts/index.ts";

export type PackageKind = "docx" | "xlsx" | "pptx" | "ods" | "zip";
export type PackageCheck = "ok" | "not_this_kind" | "too_large";
export type StoredPackageLimits = {
  readonly maxEntries: number;
  /** Declared unpacked bytes of all entries together. */
  readonly maxTotalBytes: number;
  /** Declared unpacked bytes over the bytes of the file. */
  readonly maxRatio: number;
};

export const STORED_PACKAGE_LIMITS: StoredPackageLimits = Object.freeze({
  maxEntries: 10_000,
  maxTotalBytes: 512 * 1024 * 1024,
  maxRatio: 200,
});

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const LOCAL_SIZE = 30;
const CENTRAL_SIZE = 46;
const END_SIZE = 22;
const ZIP64_END = 0x06064b50;
const ZIP64_END_SIZE = 56;
const ZIP64_LOCATOR = 0x07064b50;
const ZIP64_LOCATOR_SIZE = 20;
const ZIP64_EXTRA = 0x0001;
const ALL_ONES = 0xffffffff;
const ODS_MIMETYPE = "application/vnd.oasis.opendocument.spreadsheet";
const PART_OF = { docx: "word/", xlsx: "xl/", pptx: "ppt/" } as const;

/** The end record whose comment ends exactly at the end of the file, or -1. */
function endRecord(bytes: Buffer): number {
  const last = bytes.length - END_SIZE;
  for (let at = last; at >= Math.max(0, last - 0xffff); at -= 1) {
    if (
      bytes.readUInt32LE(at) === END &&
      at + END_SIZE + bytes.readUInt16LE(at + 20) === bytes.length
    )
      return at;
  }
  return -1;
}

/** ODF 1.2 part 3 §3.3: the first entry is "mimetype", stored, and holds the media type. */
function startsWithMimetype(bytes: Buffer, mimetype: string): boolean {
  const nameEnd = LOCAL_SIZE + bytes.readUInt16LE(26);
  const start = nameEnd + bytes.readUInt16LE(28);
  return (
    bytes.readUInt16LE(8) === 0 &&
    bytes.toString("latin1", LOCAL_SIZE, nameEnd) === "mimetype" &&
    // The next header follows at once, so a longer value is another type.
    bytes.toString("latin1", start, start + mimetype.length + 2) === `${mimetype}PK`
  );
}

const u64 = (bytes: Buffer, at: number) => Number(bytes.readBigUInt64LE(at));

/**
 * Where the ZIP64 end record starts, when the file has one. A writer that does not know the sizes
 * in advance (Java spreadsheets, `zip` from a pipe) writes ZIP64 into small files too.
 */
function zip64End(bytes: Buffer, end: number): number | undefined {
  const at = end - ZIP64_END_SIZE - ZIP64_LOCATOR_SIZE;
  return at >= 0 &&
    bytes.readUInt32LE(at) === ZIP64_END &&
    bytes.readUInt32LE(at + ZIP64_END_SIZE) === ZIP64_LOCATOR
    ? at
    : undefined;
}

/** The unpacked size in the ZIP64 extra field, where it stands first; without the field unknown. */
function zip64Size(bytes: Buffer, from: number, to: number): number {
  for (let at = from; at + 4 <= to; at += 4 + bytes.readUInt16LE(at + 2)) {
    if (bytes.readUInt16LE(at) !== ZIP64_EXTRA) continue;
    return bytes.readUInt16LE(at + 2) >= 8 && at + 12 <= to ? u64(bytes, at + 4) : Infinity;
  }
  return Infinity;
}

/** Whether the bytes are a package of this kind within the limits. */
export function checkStoredPackage(
  input: Uint8Array,
  kind: PackageKind,
  limits: StoredPackageLimits = STORED_PACKAGE_LIMITS,
): PackageCheck {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.length < LOCAL_SIZE + END_SIZE || bytes.readUInt32LE(0) !== LOCAL)
    return "not_this_kind";
  const end = endRecord(bytes);
  if (end < 0) return "not_this_kind";
  const zip64 = zip64End(bytes, end);
  const directoryEnd = zip64 ?? end;
  const count = zip64 === undefined ? bytes.readUInt16LE(end + 10) : u64(bytes, zip64 + 32);
  if (count > limits.maxEntries) return "too_large";
  let at = zip64 === undefined ? bytes.readUInt32LE(end + 16) : u64(bytes, zip64 + 48);
  let total = 0;
  const names: string[] = [];
  for (let index = 0; index < count; index += 1) {
    if (at + CENTRAL_SIZE > directoryEnd || bytes.readUInt32LE(at) !== CENTRAL)
      return "not_this_kind";
    const nameEnd = at + CENTRAL_SIZE + bytes.readUInt16LE(at + 28);
    const extraEnd = nameEnd + bytes.readUInt16LE(at + 30);
    const next = extraEnd + bytes.readUInt16LE(at + 32);
    if (next > directoryEnd) return "not_this_kind";
    const unpacked = bytes.readUInt32LE(at + 24);
    total += unpacked === ALL_ONES ? zip64Size(bytes, nameEnd, extraEnd) : unpacked;
    if (total > limits.maxTotalBytes || total > bytes.length * limits.maxRatio) return "too_large";
    names.push(bytes.toString("latin1", at + CENTRAL_SIZE, nameEnd).toLowerCase());
    at = next;
  }
  // The directory ends where the end records start: a count smaller than what is there hides entries.
  if (names.length === 0 || at !== directoryEnd) return "not_this_kind";
  if (kind === "zip") return "ok";
  if (kind === "ods") return startsWithMimetype(bytes, ODS_MIMETYPE) ? "ok" : "not_this_kind";
  const part = PART_OF[kind];
  return names.includes("[content_types].xml") && names.some((name) => name.startsWith(part))
    ? "ok"
    : "not_this_kind";
}

const TOO_LARGE: ReadonlySet<string> = new Set<ImportReadRejectCode>([
  "FILE_TOO_LARGE",
  "ZIP_TOO_MANY_ENTRIES",
  "ZIP_PART_TOO_LARGE",
  "ZIP_TOTAL_TOO_LARGE",
  "ZIP_RATIO_EXCEEDED",
  "CONTENT_TOO_LARGE",
  "PDF_TOO_MANY_PAGES",
]);

/** Whether a reader refused the file for its size (packed, unpacked, parts, pages), not its content. */
export function isTooLarge(code: string): boolean {
  return TOO_LARGE.has(code);
}
