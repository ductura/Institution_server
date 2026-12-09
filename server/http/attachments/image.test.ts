import { describe, expect, it } from "vitest";

import { IMAGE_MAX_PIXELS, imageDetails, jpegTooLarge } from "./image.ts";

// SIG-OTPORNOST-SRV: the size of an image is judged from its header alone.

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, Buffer.from(type, "ascii"), data, Buffer.alloc(4)]);
}

/** A whole PNG as imageDetails walks it: signature, IHDR, one IDAT, IEND. */
function png(width: number, height: number): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", header),
    chunk("IDAT", Buffer.from([0])),
    Buffer.from("0000000049454e44ae426082", "hex"),
  ]);
}

/** A baseline JPEG: SOI, an APP0, a frame header, a scan header, one byte, EOI. */
function jpeg(width: number, height: number, frame = 0xc0): Buffer {
  const sof = Buffer.from([0xff, frame, 0x00, 0x0b, 8, 0, 0, 0, 0, 1, 1, 0x11, 0]);
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x4a, 0x46]),
    sof,
    Buffer.from([0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0]),
    Buffer.from([0x12, 0xff, 0xd9]),
  ]);
}

describe("imageDetails: pixels in all", () => {
  it("takes an image at the limit and refuses one pixel row more", () => {
    expect(10_000 * 5000).toBe(IMAGE_MAX_PIXELS);
    expect(imageDetails(png(10_000, 5000))).toMatchObject({
      pixelWidth: 10_000,
      pixelHeight: 5000,
    });
    expect(imageDetails(png(10_000, 5001))).toBeUndefined();
    expect(imageDetails(jpeg(10_000, 5000))).toMatchObject({ mediaType: "image/jpeg" });
    expect(imageDetails(jpeg(10_000, 5001))).toBeUndefined();
  });

  it("takes a 50 megapixel phone photo", () => {
    expect(imageDetails(jpeg(8160, 6120))).toMatchObject({ pixelWidth: 8160, pixelHeight: 6120 });
  });

  it("refuses a picture within each side but too large in all", () => {
    expect(imageDetails(png(20_000, 20_000))).toBeUndefined();
    expect(imageDetails(jpeg(20_000, 20_000))).toBeUndefined();
  });

  it("keeps the limit of a side", () => {
    expect(imageDetails(png(20_001, 1))).toBeUndefined();
    expect(imageDetails(png(20_000, 1))).toMatchObject({ pixelWidth: 20_000 });
  });
});

describe("jpegTooLarge", () => {
  it("refuses a frame header over the limit, in every kind of frame", () => {
    expect(jpegTooLarge(jpeg(10_000, 5001))).toBe(true);
    expect(jpegTooLarge(jpeg(65_535, 65_535, 0xc2))).toBe(true);
    expect(jpegTooLarge(jpeg(30_000, 10, 0xc3))).toBe(true);
    expect(jpegTooLarge(jpeg(20_000, 20_000, 0xcf))).toBe(true);
  });

  it("takes a frame header within the limit", () => {
    expect(jpegTooLarge(jpeg(10_000, 5000))).toBe(false);
    expect(jpegTooLarge(jpeg(1, 1, 0xc1))).toBe(false);
  });

  it("skips stray bytes before a marker, as a tolerant reader does", () => {
    const huge = jpeg(65_535, 65_535);
    const stray = Buffer.concat([huge.subarray(0, 8), Buffer.from([0x00, 0x42]), huge.subarray(8)]);
    expect(jpegTooLarge(stray)).toBe(true);
    const first = Buffer.concat([Buffer.from([0xff, 0xd8, 0x00]), huge.subarray(2)]);
    expect(jpegTooLarge(first)).toBe(true);
  });

  it("leaves bytes it cannot walk to the caller's own check", () => {
    expect(jpegTooLarge(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x0d, 0x0a, 0xff, 0xd9]))).toBe(false);
    expect(jpegTooLarge(Buffer.from([0xff, 0xd8]))).toBe(false);
    expect(jpegTooLarge(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
  });

  it("reads no header after the scan starts", () => {
    const late = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02]),
      jpeg(65_535, 65_535).subarray(2),
    ]);
    expect(jpegTooLarge(late)).toBe(false);
  });
});
