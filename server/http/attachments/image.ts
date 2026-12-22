import type { WorkAttachmentMediaType } from "../../database/index.ts";

/** The raster types read here; an SVG is read by sanitizeSvg (SLIKA-SVG-SRV). */
export type RasterMediaType = Exclude<WorkAttachmentMediaType, "image/svg+xml">;

const PNG_SIGNATURE = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
const PNG_END = Buffer.from("0000000049454e44ae426082", "hex");
const JPEG_FRAMES = new Set([0xc0, 0xc1, 0xc2]);

/** The longest side of an image, in pixels. */
export const IMAGE_MAX_SIDE = 20_000;
/**
 * SIG-OTPORNOST-SRV: at most this many pixels in all (10 000 by 5000; a 48 or 50
 * megapixel phone photo still fits), judged from the header before anything is
 * stored, so no image too large to decode reaches a reader.
 */
export const IMAGE_MAX_PIXELS = 50_000_000;

function pngDimensions(bytes: Buffer): [number, number] | undefined {
  if (bytes.length < 57 || !bytes.subarray(-12).equals(PNG_END)) return;
  let hasData = false;
  const end = bytes.length - PNG_END.length;
  for (let offset = 8; offset < end;) {
    if (end - offset < 12) return;
    const crcOffset = offset + 8 + bytes.readUInt32BE(offset);
    if (crcOffset + 4 > end) return;
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    if (type === "IEND") return;
    if (type === "IDAT" && crcOffset > offset + 8) hasData = true;
    offset = crcOffset + 4;
  }
  if (hasData) return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

function jpegDimensions(bytes: Buffer): [number, number] | undefined {
  if (bytes.readUInt16BE(0) !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return;
  let dimensions: [number, number] | undefined;
  for (let offset = 2; offset + 4 < bytes.length;) {
    if (bytes[offset++] !== 0xff) return;
    while (bytes[offset] === 0xff) offset++;
    if (offset + 3 > bytes.length) return;
    const marker = bytes[offset++]!;
    const length = bytes.readUInt16BE(offset);
    if (length < 2 || offset + length > bytes.length - 2) return;
    if (JPEG_FRAMES.has(marker) && length >= 11) {
      dimensions = [bytes.readUInt16BE(offset + 5), bytes.readUInt16BE(offset + 3)];
    }
    if (marker === 0xda && length >= 8 && offset + length < bytes.length - 2) return dimensions;
    if (marker === 0xd9) return;
    offset += length;
  }
}

/** Every start-of-frame marker: C0 to CF without DHT (C4), JPG (C8) and DAC (CC). */
const ANY_JPEG_FRAME = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

/**
 * SIG-OTPORNOST-SRV: true when a frame header before the scan, found by walking the
 * segments, gives a side over IMAGE_MAX_SIDE or more than IMAGE_MAX_PIXELS in all.
 * Stray bytes between segments are skipped up to the next FF, as a tolerant reader
 * skips them. Bytes it cannot walk further are left to the caller's own check: a
 * reader cannot draw a JPEG without a frame header, so only a header too large is
 * refused here.
 */
export function jpegTooLarge(bytes: Uint8Array): boolean {
  const view = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 2; offset + 4 <= view.length;) {
    while (offset < view.length && view[offset] !== 0xff) offset++;
    while (view[offset] === 0xff) offset++;
    const marker = view[offset++];
    if (marker === undefined || marker === 0xda || marker === 0xd9) return false;
    if (offset + 2 > view.length) return false;
    const length = view.readUInt16BE(offset);
    if (length < 2 || offset + length > view.length) return false;
    if (ANY_JPEG_FRAME(marker) && length >= 7) {
      const height = view.readUInt16BE(offset + 3);
      const width = view.readUInt16BE(offset + 5);
      return width > IMAGE_MAX_SIDE || height > IMAGE_MAX_SIDE || width * height > IMAGE_MAX_PIXELS;
    }
    offset += length;
  }
  return false;
}

export function imageDetails(
  bytes: Buffer,
): { mediaType: RasterMediaType; pixelWidth: number; pixelHeight: number } | undefined {
  if (bytes.length < 4) return;
  const png = bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
  const dimensions = png ? pngDimensions(bytes) : jpegDimensions(bytes);
  if (dimensions === undefined || dimensions.some((size) => size < 1 || size > IMAGE_MAX_SIDE)) {
    return;
  }
  const [pixelWidth, pixelHeight] = dimensions;
  if (pixelWidth * pixelHeight > IMAGE_MAX_PIXELS) return;
  return { mediaType: png ? "image/png" : "image/jpeg", pixelWidth, pixelHeight };
}
