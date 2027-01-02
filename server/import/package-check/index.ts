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
  const count = bytes.readUInt16LE(end + 10);
  if (count > limits.maxEntries) return "too_large";
  let at = bytes.readUInt32LE(end + 16);
  let total = 0;
  const names: string[] = [];
  for (let index = 0; index < count; index += 1) {
    if (at + CENTRAL_SIZE > end || bytes.readUInt32LE(at) !== CENTRAL) return "not_this_kind";
    const unpacked = bytes.readUInt32LE(at + 24);
    // ZIP64 keeps the real size elsewhere; no file this small needs it, so the size is unknown.
    if (unpacked === ALL_ONES) return "too_large";
    total += unpacked;
    if (total > limits.maxTotalBytes || total > bytes.length * limits.maxRatio) return "too_large";
    const nameEnd = at + CENTRAL_SIZE + bytes.readUInt16LE(at + 28);
    const next = nameEnd + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32);
    if (next > end) return "not_this_kind";
    names.push(bytes.toString("latin1", at + CENTRAL_SIZE, nameEnd).toLowerCase());
    at = next;
  }
  // The directory ends at the end record: a count smaller than what is there hides entries.
  if (names.length === 0 || at !== end) return "not_this_kind";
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
