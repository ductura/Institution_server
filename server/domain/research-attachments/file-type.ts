// The file types of a research attachment (SRV-PRILOZI-ISTR) and the check of
// the bytes against them. The type is never taken from the client: the server
// derives it from the extension of the file name and then checks that the
// bytes are that kind of file. Text types (CSV, TSV, plain text, JSON) must be
// UTF-8 without a NUL byte (that JSON also parses is checked where bytes may
// be decoded, in server/http/research-attachments/service.ts); PDF starts with
// "%PDF-"; the Office, OpenDocument and ZIP types are ZIP archives
// ("PK\x03\x04"). No HTML, SVG or other type a browser would run is on the list.

export const RESEARCH_ATTACHMENT_KINDS = ["dataset", "questionnaire", "code"] as const;
export type ResearchAttachmentKind = (typeof RESEARCH_ATTACHMENT_KINDS)[number];

export const RESEARCH_ATTACHMENT_MEDIA_TYPES = [
  "text/csv",
  "text/tab-separated-values",
  "text/plain",
  "application/json",
  "application/pdf",
  "application/zip",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.oasis.opendocument.spreadsheet",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
] as const;
export type ResearchAttachmentMediaType = (typeof RESEARCH_ATTACHMENT_MEDIA_TYPES)[number];

/** 10 MiB per file; 50 files and 200 MiB per work (the database holds the same bounds). */
export const RESEARCH_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const RESEARCH_ATTACHMENT_MAX_FILES = 50;
export const RESEARCH_ATTACHMENT_MAX_TOTAL_BYTES = 200 * 1024 * 1024;

const BY_EXTENSION: ReadonlyMap<string, ResearchAttachmentMediaType> = new Map([
  ["csv", "text/csv"],
  ["tsv", "text/tab-separated-values"],
  ["txt", "text/plain"],
  // Source code is stored as plain text; the browser never runs it.
  ["py", "text/plain"],
  ["r", "text/plain"],
  ["do", "text/plain"],
  ["sps", "text/plain"],
  ["sql", "text/plain"],
  ["md", "text/plain"],
  ["json", "application/json"],
  ["pdf", "application/pdf"],
  ["zip", "application/zip"],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  ["ods", "application/vnd.oasis.opendocument.spreadsheet"],
  ["docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
]);

const TEXT_TYPES: ReadonlySet<ResearchAttachmentMediaType> = new Set([
  "text/csv",
  "text/tab-separated-values",
  "text/plain",
  "application/json",
]);

/** Any C0 or C1 control character, or DEL. */
const CONTROL = {
  test: (text: string): boolean =>
    [...text].some((char) => {
      const code = char.codePointAt(0)!;
      return code < 0x20 || (code >= 0x7f && code <= 0x9f);
    }),
};

export function isResearchAttachmentKind(value: unknown): value is ResearchAttachmentKind {
  return (RESEARCH_ATTACHMENT_KINDS as readonly unknown[]).includes(value);
}

export function isResearchAttachmentMediaType(
  value: unknown,
): value is ResearchAttachmentMediaType {
  return (RESEARCH_ATTACHMENT_MEDIA_TYPES as readonly unknown[]).includes(value);
}

/** A file name without a path: 1 to 255 characters, trimmed, no slash, backslash or control character, not "." or "..". */
export function isResearchAttachmentFileName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    [...value].length <= 255 &&
    value === value.trim() &&
    !CONTROL.test(value) &&
    !/[/\\]/u.test(value) &&
    value !== "." &&
    value !== ".."
  );
}

/** The media type a file name names by its extension, or undefined for a name or extension not on the list. */
export function mediaTypeOfFileName(fileName: string): ResearchAttachmentMediaType | undefined {
  if (!isResearchAttachmentFileName(fileName)) return undefined;
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0 || dot === fileName.length - 1) return undefined;
  return BY_EXTENSION.get(fileName.slice(dot + 1).toLowerCase());
}

/** Whether the bytes begin with the prefix. */
export function startsWith(bytes: Uint8Array, prefix: readonly number[]): boolean {
  return prefix.every((byte, index) => bytes[index] === byte);
}

/** Whether the bytes are well-formed UTF-8 (RFC 3629: no overlong form, no surrogate, at most U+10FFFF) without NUL. */
export function isUtf8(bytes: Uint8Array): boolean {
  let index = 0;
  while (index < bytes.length) {
    const first = bytes[index]!;
    if (first === 0) return false;
    if (first < 0x80) {
      index += 1;
      continue;
    }
    let length: number;
    let low = 0x80;
    let high = 0xbf;
    if (first >= 0xc2 && first <= 0xdf) length = 2;
    else if (first >= 0xe0 && first <= 0xef) {
      length = 3;
      if (first === 0xe0) low = 0xa0;
      if (first === 0xed) high = 0x9f;
    } else if (first >= 0xf0 && first <= 0xf4) {
      length = 4;
      if (first === 0xf0) low = 0x90;
      if (first === 0xf4) high = 0x8f;
    } else return false;
    if (index + length > bytes.length) return false;
    const second = bytes[index + 1]!;
    if (second < low || second > high) return false;
    for (let next = index + 2; next < index + length; next += 1) {
      const byte = bytes[next]!;
      if (byte < 0x80 || byte > 0xbf) return false;
    }
    index += length;
  }
  return true;
}

/** Whether the bytes are a file of the type: the checks in the header comment. An empty file never is. */
export function bytesMatchMediaType(
  bytes: Uint8Array,
  mediaType: ResearchAttachmentMediaType,
): boolean {
  if (bytes.length === 0) return false;
  if (TEXT_TYPES.has(mediaType)) return isUtf8(bytes);
  if (mediaType === "application/pdf") return startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d]);
  return startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]);
}
