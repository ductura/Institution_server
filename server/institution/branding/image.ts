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

/** Width and height of a VP8 or VP8L chunk at `at` with `size` bytes, when it carries image data. */
function bitstreamSize(
  bytes: Buffer,
  type: string,
  at: number,
  size: number,
): [number, number] | undefined {
  if (type === "VP8 ") {
    // Frame tag (3), start code 9D 01 2A, 14-bit width and height, then the frame itself.
    if (size <= 10 || bytes[at + 3] !== 0x9d || bytes[at + 4] !== 0x01 || bytes[at + 5] !== 0x2a)
      return;
    return [bytes.readUInt16LE(at + 6) & 0x3fff, bytes.readUInt16LE(at + 8) & 0x3fff];
  }
  if (type === "VP8L") {
    // Signature 2F, 14-bit width-1 and height-1, then the image stream.
    if (size <= 5 || bytes[at] !== 0x2f) return;
    const bits = bytes.readUInt32LE(at + 1);
    return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
  return undefined;
}

/**
 * Width and height of a still WebP: the RIFF chunks fill the file exactly,
 * and it holds one VP8 or VP8L bitstream with image data, either as its only
 * chunk or after a VP8X header whose canvas has the same size. A file with no
 * bitstream (a VP8X header alone) or an animation (ANIM, ANMF) is refused.
 */
function webpSize(bytes: Buffer): [number, number] | undefined {
  if (bytes.length < 30) return;
  if (bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP")
    return;
  // The RIFF size counts everything after its own eight bytes, and the file ends there.
  if (bytes.readUInt32LE(4) + 8 !== bytes.length) return;
  const chunks: { type: string; at: number; size: number }[] = [];
  for (let offset = 12; offset < bytes.length;) {
    if (bytes.length - offset < 8) return;
    const size = bytes.readUInt32LE(offset + 4);
    const next = offset + 8 + size + (size % 2);
    if (next > bytes.length) return;
    chunks.push({ type: bytes.toString("latin1", offset, offset + 4), at: offset + 8, size });
    offset = next;
  }
  const [first, ...rest] = chunks;
  if (first === undefined) return;
  if (first.type !== "VP8X") {
    return chunks.length === 1 ? bitstreamSize(bytes, first.type, first.at, first.size) : undefined;
  }
  if (first.size < 10 || rest.some((c) => c.type === "ANIM" || c.type === "ANMF")) return;
  const streams = rest.filter((c) => c.type === "VP8 " || c.type === "VP8L");
  if (streams.length !== 1) return;
  const stream = bitstreamSize(bytes, streams[0]!.type, streams[0]!.at, streams[0]!.size);
  const canvas: [number, number] = [
    bytes.readUIntLE(first.at + 4, 3) + 1,
    bytes.readUIntLE(first.at + 7, 3) + 1,
  ];
  if (stream === undefined || stream[0] !== canvas[0] || stream[1] !== canvas[1]) return;
  return canvas;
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
