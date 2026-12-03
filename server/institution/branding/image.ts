// SRV-USTANOVA-ZNAK: the logo of an institution is PNG or WebP only, never
// SVG or any other type, at most 256 KiB and 4096 pixels a side. The bytes are
// read here, not trusted from the declared type: the file must start with the
// signature of that type and its header must give the size. The table checks
// the signature, the size and the hash again (migration 20261221400000).

export const LOGO_MAX_BYTES = 262_144;
export const LOGO_MAX_PIXELS = 4096;

export type LogoMediaType = "image/png" | "image/webp";

export type Logo = {
  readonly mediaType: LogoMediaType;
  readonly bytes: Buffer;
  readonly width: number;
  readonly height: number;
};

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const PNG_END = Buffer.from("0000000049454e44ae426082", "hex");

/** Width and height from IHDR, when the chunks run from IHDR to IEND with image data. */
function pngSize(bytes: Buffer): [number, number] | undefined {
  if (bytes.length < 57 || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return;
  if (!bytes.subarray(-PNG_END.length).equals(PNG_END)) return;
  let hasData = false;
  const end = bytes.length - PNG_END.length;
  for (let offset = 8; offset < end;) {
    if (end - offset < 12) return;
    const next = offset + 12 + bytes.readUInt32BE(offset);
    if (next > end) return;
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    if (type === "IEND") return;
    if (type === "IDAT" && next > offset + 12) hasData = true;
    offset = next;
  }
  return hasData ? [bytes.readUInt32BE(16), bytes.readUInt32BE(20)] : undefined;
}

/** Width and height from the first chunk of a WebP (VP8, VP8L or VP8X). */
function webpSize(bytes: Buffer): [number, number] | undefined {
  if (bytes.length < 30) return;
  if (bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP")
    return;
  // The RIFF size counts everything after its own eight bytes, and the file ends there.
  if (bytes.readUInt32LE(4) + 8 !== bytes.length) return;
  const chunk = bytes.toString("latin1", 12, 16);
  if (bytes.readUInt32LE(16) + 20 > bytes.length) return;
  if (chunk === "VP8 ") {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return;
    return [bytes.readUInt16LE(26) & 0x3fff, bytes.readUInt16LE(28) & 0x3fff];
  }
  if (chunk === "VP8L") {
    if (bytes[20] !== 0x2f) return;
    const bits = bytes.readUInt32LE(21);
    return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
  if (chunk === "VP8X") {
    return [bytes.readUIntLE(24, 3) + 1, bytes.readUIntLE(27, 3) + 1];
  }
  return undefined;
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/u;

/**
 * The logo of `base64` as `mediaType`, or undefined when the Base64 is not
 * canonical, the bytes are over the limit, they are not a whole file of that
 * type or a side is outside 1 to 4096 pixels. Never throws.
 */
export function readLogo(mediaType: unknown, base64: unknown): Logo | undefined {
  if (mediaType !== "image/png" && mediaType !== "image/webp") return;
  if (typeof base64 !== "string" || base64.length % 4 !== 0 || !BASE64.test(base64)) return;
  if (base64.length > Math.ceil(LOGO_MAX_BYTES / 3) * 4) return;
  const bytes = Buffer.from(base64, "base64");
  // Only the one spelling of these bytes: no dropped bits in the padding.
  if (bytes.toString("base64") !== base64 || bytes.length > LOGO_MAX_BYTES) return;
  const size = mediaType === "image/png" ? pngSize(bytes) : webpSize(bytes);
  if (size === undefined) return;
  const [width, height] = size;
  if (width < 1 || height < 1 || width > LOGO_MAX_PIXELS || height > LOGO_MAX_PIXELS) return;
  return { mediaType, bytes, width, height };
}
