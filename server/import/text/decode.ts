// The bytes of a text file as text, or the reason it is not one (UVOZ-TEX-MD-SRV).
// Same first steps as the other readers: size, then format. A file of another
// import format (ZIP container, PDF), a NUL byte or text that is not UTF-8 is
// not Markdown or LaTeX, so it is refused with the contract's code and never
// guessed at. A leading byte order mark is dropped; line ends are made LF.
import type { ImportReadLimitsV1, ImportReadRejectCode } from "../../contracts/index.ts";

export type DecodedText =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly code: ImportReadRejectCode };

const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];

const startsWith = (bytes: Uint8Array, magic: readonly number[]) =>
  magic.every((byte, i) => bytes[i] === byte);

export function decodeTextFile(bytes: Uint8Array, limits: ImportReadLimitsV1): DecodedText {
  if (bytes.length === 0) return { ok: false, code: "FILE_EMPTY" };
  if (bytes.length > limits.maxInputBytes) return { ok: false, code: "FILE_TOO_LARGE" };
  if (startsWith(bytes, ZIP_MAGIC) || startsWith(bytes, PDF_MAGIC) || bytes.includes(0)) {
    return { ok: false, code: "FORMAT_NOT_ALLOWED" };
  }
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let text = buffer.toString("utf8");
  // Invalid sequences decode to U+FFFD, so valid UTF-8 is exactly what encodes back to the same bytes.
  if (!Buffer.from(text, "utf8").equals(buffer)) return { ok: false, code: "FORMAT_NOT_ALLOWED" };
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  text = text.replace(/\r\n?/g, "\n");
  return text.trim() === "" ? { ok: false, code: "FILE_EMPTY" } : { ok: true, text };
}
