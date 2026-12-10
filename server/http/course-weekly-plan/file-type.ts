// NF-KOL-TJEDNI-SRV: the type of a file of the weekly plan. The name's extension and the bytes
// must agree: a PDF starts with "%PDF-"; a .pptx and a .docx are ZIP packages (local file header
// "PK\x03\x04") whose central directory names the part folder of their kind (ppt/ or word/).
// Anything else is not recognised, so nothing a browser could run is ever stored or served.

export const PDF = "application/pdf";
export const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
export const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const BY_EXTENSION = new Map<string, { mediaType: string; part?: string }>([
  ["pdf", { mediaType: PDF }],
  ["pptx", { mediaType: PPTX, part: "ppt/" }],
  ["docx", { mediaType: DOCX, part: "word/" }],
]);

const ZIP_LOCAL = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const ZIP_CENTRAL = Buffer.from([0x50, 0x4b, 0x01, 0x02]);

/** The names in the central directory of a ZIP package (at most `limit` of them). */
function zipEntryNames(bytes: Buffer, limit = 10_000): string[] {
  const names: string[] = [];
  let at = bytes.indexOf(ZIP_CENTRAL);
  while (at !== -1 && at + 46 <= bytes.length && names.length < limit) {
    const nameLength = bytes.readUInt16LE(at + 28);
    const extraLength = bytes.readUInt16LE(at + 30);
    const commentLength = bytes.readUInt16LE(at + 32);
    const end = at + 46 + nameLength;
    if (end > bytes.length) break;
    names.push(bytes.subarray(at + 46, end).toString("latin1"));
    const next = end + extraLength + commentLength;
    at = bytes.subarray(next, next + 4).equals(ZIP_CENTRAL) ? next : -1;
  }
  return names;
}

/** The media type of a file named `fileName` with these bytes, or undefined when they disagree. */
export function materialMediaType(fileName: string, bytes: Buffer): string | undefined {
  const extension = /\.([A-Za-z0-9]+)$/u.exec(fileName)?.[1]?.toLowerCase();
  const expected = extension === undefined ? undefined : BY_EXTENSION.get(extension);
  if (expected === undefined || bytes.length === 0) return undefined;
  if (expected.part === undefined) {
    return bytes.subarray(0, 5).toString("latin1") === "%PDF-" ? expected.mediaType : undefined;
  }
  if (!bytes.subarray(0, 4).equals(ZIP_LOCAL)) return undefined;
  const names = zipEntryNames(bytes);
  const hasContentTypes = names.includes("[Content_Types].xml");
  const hasPart = names.some((name) => name.startsWith(expected.part!));
  return hasContentTypes && hasPart ? expected.mediaType : undefined;
}

/** A Content-Disposition for a download of `fileName`: an ASCII name and the exact one (RFC 6266). */
export function attachmentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^A-Za-z0-9._-]/gu, "_");
  if (ascii === fileName) return `attachment; filename="${ascii}"`;
  const exact = encodeURIComponent(fileName).replace(
    /['()*!]/gu,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `attachment; filename="${ascii}"; filename*=UTF-8''${exact}`;
}
