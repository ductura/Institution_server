// SRV-USTANOVA-ZNAK: the logo of an institution is PNG or WebP only, never
// SVG or any other type, at most 256 KiB and 4096 pixels a side. The bytes are
// read here, not trusted from the declared type: the file must start with the
// signature of that type and its header must give the size. A PNG's image data
// is inflated and must give exactly the scanlines of its header; a WebP's
// bitstream is read as libwebp reads it (webp-bitstream.ts). The table checks
// the signature, the size and the hash again (migration 20261221530000).

import { Inflate } from "fflate/browser";

import { alphaWhole, losslessWhole, lossyPartitionsFit } from "./webp-bitstream.ts";

export const LOGO_MAX_BYTES = 262_144;
export const LOGO_MAX_PIXELS = 4096;
/**
 * Most bytes a PNG's image data may inflate to, filter bytes included: 4096 by
 * 4096 one-byte pixels, or 2048 by 2048 RGBA at 8 bits. Judged from IHDR before
 * inflating, so the worst accepted file costs about 80 ms on one thread, not the
 * 134 MB (about 650 ms) of 4096 by 4096 RGBA at 16 bits that fits in 256 KiB.
 */
export const LOGO_MAX_SCANLINE_BYTES = LOGO_MAX_PIXELS * (LOGO_MAX_PIXELS + 1);

export type LogoMediaType = "image/png" | "image/webp";

export type Logo = {
  readonly mediaType: LogoMediaType;
  readonly bytes: Buffer;
  readonly width: number;
  readonly height: number;
};

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const PNG_END = Buffer.from("0000000049454e44ae426082", "hex");

/** Channels per colour type, and the bit depths PNG allows for it. */
const PNG_COLOUR: Record<number, { channels: number; depths: readonly number[] }> = {
  0: { channels: 1, depths: [1, 2, 4, 8, 16] },
  2: { channels: 3, depths: [8, 16] },
  3: { channels: 1, depths: [1, 2, 4, 8] },
  4: { channels: 2, depths: [8, 16] },
  6: { channels: 4, depths: [8, 16] },
};

/** Adam7 passes as [x start, y start, x step, y step]. */
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
] as const;

/** Rows of each (sub)image as [row count, bytes per row with its filter byte]. */
function pngRows(width: number, height: number, interlaced: boolean, bits: number) {
  const row = (pixels: number) => 1 + Math.ceil((pixels * bits) / 8);
  if (!interlaced) return [[height, row(width)] as const];
  return ADAM7.flatMap(([x, y, dx, dy]) => {
    const w = width > x ? Math.ceil((width - x) / dx) : 0;
    const h = height > y ? Math.ceil((height - y) / dy) : 0;
    return w > 0 && h > 0 ? [[h, row(w)] as const] : [];
  });
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** CRC-32 of a PNG chunk's type and data. */
function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Input bytes per inflate step, so one step never yields more than about 1 MB. */
const INFLATE_STEP = 1024;

class Refused extends Error {}

/**
 * Whether `zlib` is one zlib stream (deflate, no preset dictionary) that
 * inflates to exactly the scanlines of `rows`, each starting with a filter
 * type 0 to 4, ends where the data ends and matches its Adler-32. The output
 * is checked as it streams and never kept, and inflating stops at the first
 * byte past the expected length. Scanlines over LOGO_MAX_SCANLINE_BYTES are
 * refused before anything is inflated.
 */
function scanlinesWhole(zlib: Buffer, rows: readonly (readonly [number, number])[]): boolean {
  if (zlib.length < 8) return false;
  const [cmf, flg] = [zlib[0]!, zlib[1]!];
  if ((cmf & 0x0f) !== 8 || cmf >> 4 > 7 || (cmf * 256 + flg) % 31 !== 0 || flg & 0x20)
    return false;
  const expected = rows.reduce((sum, [count, size]) => sum + count * size, 0);
  if (expected > LOGO_MAX_SCANLINE_BYTES) return false;
  let total = 0;
  let pass = 0;
  let rowsLeft = rows[0]![0];
  let inRow = 0;
  let a = 1;
  let b = 0;
  const inflater = new Inflate((chunk) => {
    if (total + chunk.length > expected) throw new Refused();
    total += chunk.length;
    for (let at = 0; at < chunk.length;) {
      if (inRow === 0 && chunk[at]! > 4) throw new Refused();
      const step = Math.min(rows[pass]![1] - inRow, chunk.length - at);
      inRow += step;
      at += step;
      if (inRow === rows[pass]![1]) {
        inRow = 0;
        if (--rowsLeft === 0 && pass + 1 < rows.length) rowsLeft = rows[++pass]![0];
      }
    }
    // Adler-32 in runs short enough that the sums stay exact before the modulo.
    for (let at = 0; at < chunk.length;) {
      const end = Math.min(at + 3800, chunk.length);
      for (; at < end; at++) b += a += chunk[at]!;
      a %= 65521;
      b %= 65521;
    }
  });
  const deflate = zlib.subarray(2, -4);
  try {
    for (let at = 0; at < deflate.length; at += INFLATE_STEP) {
      inflater.push(deflate.subarray(at, at + INFLATE_STEP), at + INFLATE_STEP >= deflate.length);
    }
  } catch {
    return false;
  }
  // The deflate stream must end where the data does: fflate keeps what it did
  // not consume, which after a clean end is nothing or the one byte that holds
  // the last bits (as server/import/docx/zip.ts, fflate pinned to one version).
  const left = inflater as unknown as { p: Uint8Array; s: { p: number } };
  if (left.p.length !== (left.s.p === 0 ? 0 : 1)) return false;
  return total === expected && ((b << 16) | a) >>> 0 === zlib.readUInt32BE(zlib.length - 4);
}

/**
 * Width and height from IHDR when the file is a whole PNG: valid IHDR fields,
 * every chunk with its CRC, a palette for a palette image, one run of IDAT
 * chunks whose zlib stream inflates to exactly the scanlines IHDR describes
 * (each with a filter type 0 to 4), then IEND. Codex on #1217: a frame with
 * any IDAT bytes was taken before.
 */
function pngSize(bytes: Buffer): [number, number] | undefined {
  if (bytes.length < 57 || !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return;
  if (!bytes.subarray(-PNG_END.length).equals(PNG_END)) return;
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const [depth, colour, compression, filter, interlace] = bytes.subarray(24, 29);
  const kind = PNG_COLOUR[colour!];
  if (kind === undefined || !kind.depths.includes(depth!)) return;
  if (compression !== 0 || filter !== 0 || (interlace !== 0 && interlace !== 1)) return;
  // The size is judged before inflating, so a bomb never asks for more than 4096 a side.
  if (width < 1 || height < 1 || width > LOGO_MAX_PIXELS || height > LOGO_MAX_PIXELS) return;
  const data: Buffer[] = [];
  let palette = false;
  let dataEnded = false;
  const end = bytes.length - PNG_END.length;
  for (let offset = 8; offset < end;) {
    if (end - offset < 12) return;
    const length = bytes.readUInt32BE(offset);
    const next = offset + 12 + length;
    if (next > end) return;
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    if (crc32(bytes.subarray(offset + 4, next - 4)) !== bytes.readUInt32BE(next - 4)) return;
    if (type === "IEND" || (type === "IHDR" && offset !== 8)) return;
    if (type === "PLTE") {
      if (colour === 0 || colour === 4 || data.length > 0 || palette) return;
      if (length === 0 || length % 3 !== 0) return;
      if (length / 3 > 256 || (colour === 3 && length / 3 > 2 ** depth!)) return;
      palette = true;
    }
    if (type === "IDAT") {
      // IDAT chunks follow one another; another chunk between them ends the image data.
      if (dataEnded) return;
      data.push(bytes.subarray(offset + 8, next - 4));
    } else if (data.length > 0) {
      dataEnded = true;
    }
    offset = next;
  }
  if (data.length === 0 || (colour === 3 && !palette)) return;
  const rows = pngRows(width, height, interlace === 1, depth! * kind.channels);
  return scanlinesWhole(Buffer.concat(data), rows) ? [width, height] : undefined;
}

/**
 * Width and height of a VP8 or VP8L chunk at `at` with `size` bytes, when its
 * header is one a decoder takes and its image data reads as libwebp reads it
 * (webp-bitstream.ts). Codex on #1226: a VP8L header with version bits 7 and
 * zero-filled data was taken as a logo; on #1227: a valid header with zeros.
 */
function bitstreamSize(
  bytes: Buffer,
  type: string,
  at: number,
  size: number,
): [number, number] | undefined {
  if (type === "VP8 ") {
    // Frame tag (3): key frame bit 0, version 0 to 3, shown, 19-bit size of the
    // first partition; start code 9D 01 2A; 14-bit width and height. The first
    // partition must lie inside the chunk with token data after it.
    if (size <= 10) return;
    const tag = bytes.readUIntLE(at, 3);
    const keyFrame = (tag & 1) === 0;
    const version = (tag >>> 1) & 7;
    const shown = (tag >>> 4) & 1;
    const partition = tag >>> 5;
    if (!keyFrame || version > 3 || shown !== 1 || partition === 0 || 10 + partition >= size)
      return;
    if (bytes[at + 3] !== 0x9d || bytes[at + 4] !== 0x01 || bytes[at + 5] !== 0x2a) return;
    const [width, height] = [
      bytes.readUInt16LE(at + 6) & 0x3fff,
      bytes.readUInt16LE(at + 8) & 0x3fff,
    ];
    // The size is judged before the partitions or an alpha plane of this frame
    // size are read, as for VP8L: the canvas must match it.
    if (width < 1 || height < 1 || width > LOGO_MAX_PIXELS || height > LOGO_MAX_PIXELS) return;
    if (!lossyPartitionsFit(bytes, at + 10, partition, at + size)) return;
    return [width, height];
  }
  if (type === "VP8L") {
    // Signature 2F, 14-bit width-1 and height-1, alpha bit, 3 version bits that
    // must be 0, then the image stream.
    if (size <= 5 || bytes[at] !== 0x2f) return;
    const bits = bytes.readUInt32LE(at + 1);
    if (bits >>> 29 !== 0) return;
    const [width, height] = [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
    // The size is judged before the image stream is read (codex on #1227).
    if (width > LOGO_MAX_PIXELS || height > LOGO_MAX_PIXELS) return;
    return losslessWhole(bytes, at + 5, at + size, width, height) ? [width, height] : undefined;
  }
  return undefined;
}

/**
 * Width and height of a still WebP: the RIFF chunks fill the file exactly,
 * and it holds one VP8 or VP8L bitstream with image data, either as its only
 * chunk or after a VP8X header whose canvas has the same size, with at most
 * one whole alpha plane before a lossy frame. A file with no bitstream (a VP8X
 * header alone) or an animation (ANIM, ANMF) is refused.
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
  // Flags: the animation bit (0x02) is set only for an animation.
  if (bytes[first.at]! & 0x02) return;
  const streams = rest.filter((c) => c.type === "VP8 " || c.type === "VP8L");
  if (streams.length !== 1) return;
  const stream = bitstreamSize(bytes, streams[0]!.type, streams[0]!.at, streams[0]!.size);
  const canvas: [number, number] = [
    bytes.readUIntLE(first.at + 4, 3) + 1,
    bytes.readUIntLE(first.at + 7, 3) + 1,
  ];
  if (stream === undefined || stream[0] !== canvas[0] || stream[1] !== canvas[1]) return;
  // An alpha plane belongs to a lossy frame only: one ALPH before it, read whole.
  const alpha = rest.filter((c) => c.type === "ALPH");
  if (alpha.length === 0) return canvas;
  if (alpha.length > 1 || streams[0]!.type !== "VP8 " || alpha[0]!.at > streams[0]!.at) return;
  return alphaWhole(bytes, alpha[0]!.at, alpha[0]!.at + alpha[0]!.size, ...canvas)
    ? canvas
    : undefined;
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
