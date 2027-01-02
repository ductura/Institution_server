// NF-KOL-TJEDNI-SRV: the type of a file of the weekly plan. The name's extension and the bytes
// must agree: a PDF starts with "%PDF-"; a .pptx and a .docx are ZIP packages (local file header
// "PK\x03\x04") whose central directory names the part folder of their kind (ppt/ or word/).
// Anything else is not recognised, so nothing a browser could run is ever stored or served.

import { checkStoredPackage } from "../../import/index.ts";

export const PDF = "application/pdf";
export const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
export const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

const BY_EXTENSION = new Map<string, { mediaType: string; package?: "pptx" | "docx" }>([
  ["pdf", { mediaType: PDF }],
  ["pptx", { mediaType: PPTX, package: "pptx" }],
  ["docx", { mediaType: DOCX, package: "docx" }],
]);

/**
 * The media type of a file named `fileName` with these bytes; undefined when they disagree,
 * "too_large" when the package unpacks past the limits (TEH-151).
 */
export function materialMediaType(fileName: string, bytes: Buffer): string | undefined {
  const extension = /\.([A-Za-z0-9]+)$/u.exec(fileName)?.[1]?.toLowerCase();
  const expected = extension === undefined ? undefined : BY_EXTENSION.get(extension);
  if (expected === undefined || bytes.length === 0) return undefined;
  if (expected.package === undefined) {
    return bytes.subarray(0, 5).toString("latin1") === "%PDF-" ? expected.mediaType : undefined;
  }
  const checked = checkStoredPackage(bytes, expected.package);
  if (checked === "too_large") return checked;
  return checked === "ok" ? expected.mediaType : undefined;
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
