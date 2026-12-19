// The file types of a drawing of a work (PRILOG-CRTEZ-VERZIJE-SRV) and the
// check of the bytes against them. The type is never taken from the client:
// the server derives it from the extension of the file name and then checks
// that the bytes are that kind of file. A DWG starts with its version tag
// ("AC1012" to "AC1039"); a DXF is either the binary form (its 22-byte
// sentinel) or the text form, whose first group (after comments, code 999)
// is 0/SECTION and whose last group is 0/EOF; a PDF starts with "%PDF-". PNG
// and SVG are checked where the bytes are rewritten (metadata removed, SVG
// sanitized), in server/http/work-drawings/service.ts. DWG and DXF are only
// stored: the application never draws them, so they always come with an
// image (PDF, PNG or SVG) that is shown instead.

export const WORK_DRAWING_MEDIA_TYPES = [
  "image/vnd.dwg",
  "image/vnd.dxf",
  "image/svg+xml",
  "application/pdf",
  "image/png",
] as const;
export type WorkDrawingMediaType = (typeof WORK_DRAWING_MEDIA_TYPES)[number];

/** The types the application shows: a drawing of one of these is its own image. */
export const WORK_DRAWING_PREVIEW_TYPES = [
  "image/svg+xml",
  "application/pdf",
  "image/png",
] as const;
export type WorkDrawingPreviewType = (typeof WORK_DRAWING_PREVIEW_TYPES)[number];

/** The bounds the database holds too: 16 MiB per file, 8 MiB per separate image, 512 KiB per SVG. */
export const WORK_DRAWING_MAX_BYTES = 16 * 1024 * 1024;
export const WORK_DRAWING_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
export const WORK_DRAWING_SVG_MAX_BYTES = 512 * 1024;
/** Per work: 50 drawings and 512 MiB stored; per drawing: 100 versions. */
export const WORK_DRAWING_MAX_DRAWINGS = 50;
export const WORK_DRAWING_MAX_TOTAL_BYTES = 512 * 1024 * 1024;
export const WORK_DRAWING_MAX_VERSIONS = 100;
/** A title of 1 to 200 characters, a summary of at most 500 (required from the second version on). */
export const WORK_DRAWING_TITLE_MAX = 200;
export const WORK_DRAWING_SUMMARY_MAX = 500;

const BY_EXTENSION: ReadonlyMap<string, WorkDrawingMediaType> = new Map([
  ["dwg", "image/vnd.dwg"],
  ["dxf", "image/vnd.dxf"],
  ["svg", "image/svg+xml"],
  ["pdf", "application/pdf"],
  ["png", "image/png"],
]);

const hasControl = (text: string): boolean =>
  [...text].some((char) => {
    const code = char.codePointAt(0)!;
    return code < 0x20 || (code >= 0x7f && code <= 0x9f);
  });

export function isWorkDrawingMediaType(value: unknown): value is WorkDrawingMediaType {
  return (WORK_DRAWING_MEDIA_TYPES as readonly unknown[]).includes(value);
}

export function isWorkDrawingPreviewType(value: unknown): value is WorkDrawingPreviewType {
  return (WORK_DRAWING_PREVIEW_TYPES as readonly unknown[]).includes(value);
}

/** One line of text of 1 to `max` characters, trimmed, without a control character. */
export function isWorkDrawingText(value: unknown, max: number): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    [...value].length <= max &&
    value === value.trim() &&
    !hasControl(value)
  );
}

/** A file name without a path: 1 to 255 characters, trimmed, no slash, backslash or control character, not "." or "..". */
export function isWorkDrawingFileName(value: unknown): value is string {
  return isWorkDrawingText(value, 255) && !/[/\\]/u.test(value) && value !== "." && value !== "..";
}

/** The media type a file name names by its extension, or undefined for a name or extension not on the list. */
export function drawingMediaTypeOfFileName(fileName: string): WorkDrawingMediaType | undefined {
  if (!isWorkDrawingFileName(fileName)) return undefined;
  const dot = fileName.lastIndexOf(".");
  if (dot <= 0 || dot === fileName.length - 1) return undefined;
  return BY_EXTENSION.get(fileName.slice(dot + 1).toLowerCase());
}

/** Whether the bytes from `start` are the ASCII text `word`. */
function bytesAre(bytes: Uint8Array, start: number, end: number, word: string): boolean {
  if (end - start !== word.length) return false;
  for (let index = 0; index < word.length; index += 1) {
    if (bytes[start + index] !== word.charCodeAt(index)) return false;
  }
  return true;
}

const isDigit = (byte: number | undefined): boolean =>
  byte !== undefined && byte >= 0x30 && byte <= 0x39;

/** A DWG file: "AC10" and two digits from 12 to 39 (R13 to the newest formats), then more bytes. */
export function isDwg(bytes: Uint8Array): boolean {
  if (
    bytes.length <= 6 ||
    !bytesAre(bytes, 0, 4, "AC10") ||
    !isDigit(bytes[4]) ||
    !isDigit(bytes[5])
  ) {
    return false;
  }
  const release = (bytes[4]! - 0x30) * 10 + (bytes[5]! - 0x30);
  return release >= 12 && release <= 39;
}

const BINARY_DXF = "AutoCAD Binary DXF\r\n\x1a\0";
const isBlank = (byte: number | undefined): boolean =>
  byte === 0x20 || byte === 0x09 || byte === 0x0d;

/** The lines of a text file as trimmed [start, end) ranges; a final empty line is dropped. */
function lineRanges(bytes: Uint8Array, from: number): Array<readonly [number, number]> {
  const lines: Array<readonly [number, number]> = [];
  let start = from;
  for (let index = from; index <= bytes.length; index += 1) {
    if (index < bytes.length && bytes[index] !== 0x0a) continue;
    let first = start;
    let last = index;
    while (first < last && isBlank(bytes[first])) first += 1;
    while (last > first && isBlank(bytes[last - 1])) last -= 1;
    lines.push([first, last]);
    start = index + 1;
  }
  const end = lines.at(-1);
  if (end !== undefined && end[0] === end[1]) lines.pop();
  return lines;
}

/** The value of a group code line (optional minus, 1 to 4 digits), or undefined. */
function groupCode(bytes: Uint8Array, [start, end]: readonly [number, number]): number | undefined {
  const negative = bytes[start] === 0x2d;
  const first = negative ? start + 1 : start;
  if (end - first < 1 || end - first > 4) return undefined;
  let value = 0;
  for (let index = first; index < end; index += 1) {
    if (!isDigit(bytes[index])) return undefined;
    value = value * 10 + (bytes[index]! - 0x30);
  }
  return negative ? -value : value;
}

/** A DXF file: the binary sentinel, or text whose first group (after 999 comments) is 0/SECTION and last is 0/EOF. */
export function isDxf(bytes: Uint8Array): boolean {
  if (bytesAre(bytes, 0, BINARY_DXF.length, BINARY_DXF)) return bytes.length > BINARY_DXF.length;
  if (bytes.length === 0 || bytes.includes(0)) return false;
  // Text DXF is ASCII or a single-byte code page (older files); only ASCII is
  // compared. A UTF-8 byte order mark is skipped.
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const lines = lineRanges(bytes, bom);
  if (lines.length < 4 || lines.length % 2 !== 0) return false;
  const codes: number[] = [];
  for (let index = 0; index < lines.length; index += 2) {
    const code = groupCode(bytes, lines[index]!);
    if (code === undefined) return false;
    codes.push(code);
  }
  const first = codes.findIndex((code) => code !== 999);
  const value = (group: number) => lines[group * 2 + 1]!;
  const last = codes.length - 1;
  return (
    first >= 0 &&
    codes[first] === 0 &&
    bytesAre(bytes, ...value(first), "SECTION") &&
    codes[last] === 0 &&
    bytesAre(bytes, ...value(last), "EOF")
  );
}

/** A PDF file: "%PDF-" and more bytes. */
export function isPdf(bytes: Uint8Array): boolean {
  return bytes.length > 5 && bytesAre(bytes, 0, 5, "%PDF-");
}
