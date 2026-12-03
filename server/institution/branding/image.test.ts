import { deflateSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { LOGO_MAX_BYTES, LOGO_MAX_SCANLINE_BYTES, readLogo } from "./image.ts";
import { parseBrandingBody } from "./input.ts";

// Invented images: headers and filler built here, never a real mark.
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (bytes: Buffer) => {
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type: string, data: Buffer) => {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length);
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc(Buffer.concat([Buffer.from(type, "latin1"), data])));
  return Buffer.concat([head, Buffer.from(type, "latin1"), data, tail]);
};
type PngShape = { depth?: number; colour?: number; interlace?: number };
/** Bytes of the scanlines a PNG of this shape holds, each with its filter byte (independent of image.ts). */
function scanlineBytes(width: number, height: number, shape: PngShape = {}): number {
  const { depth = 8, colour = 6, interlace = 0 } = shape;
  const bits = depth * (({ 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 } as Record<number, number>)[colour] ?? 1);
  const row = (w: number) => 1 + Math.ceil((w * bits) / 8);
  if (interlace === 0) return height * row(width);
  let total = 0;
  for (const [x, y, dx, dy] of [
    [0, 0, 8, 8],
    [4, 0, 8, 8],
    [0, 4, 4, 8],
    [2, 0, 4, 4],
    [0, 2, 2, 4],
    [1, 0, 2, 2],
    [0, 1, 1, 2],
  ] as const) {
    const w = Math.max(0, Math.ceil((width - x) / dx));
    const h = Math.max(0, Math.ceil((height - y) / dy));
    if (w > 0 && h > 0) total += h * row(w);
  }
  return total;
}
function ihdr(width: number, height: number, shape: PngShape = {}): Buffer {
  const data = Buffer.alloc(13);
  data.writeUInt32BE(width, 0);
  data.writeUInt32BE(height, 4);
  data.set([shape.depth ?? 8, shape.colour ?? 6, 0, 0, shape.interlace ?? 0], 8);
  return chunk("IHDR", data);
}
/** A PNG from its chunks after IHDR, ended by IEND. */
function pngOf(head: Buffer, ...chunks: Buffer[]): Buffer {
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    head,
    ...chunks,
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
/** A whole PNG of blank scanlines (filter 0, zero samples). */
function png(width: number, height: number, shape: PngShape = {}): Buffer {
  const raw = Buffer.alloc(width > 0 && height > 0 ? scanlineBytes(width, height, shape) : 1);
  return pngOf(ihdr(width, height, shape), chunk("IDAT", deflateSync(raw)));
}
function riffChunk(type: string, data: Buffer): Buffer {
  const size = Buffer.alloc(4);
  size.writeUInt32LE(data.length);
  return Buffer.concat([Buffer.from(type, "latin1"), size, data, Buffer.alloc(data.length % 2)]);
}
function riff(...chunks: Buffer[]): Buffer {
  const body = Buffer.concat([Buffer.from("WEBP", "latin1"), ...chunks]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(body.length);
  return Buffer.concat([Buffer.from("RIFF", "latin1"), size, body]);
}
/** Bits as (value, count) fields, written least significant first as VP8L packs them. */
type Field = readonly [number, number];
function packBits(fields: readonly Field[]): Buffer {
  const out: number[] = [];
  let at = 0;
  for (const [value, count] of fields)
    for (let i = 0; i < count; i++, at++) {
      if (at % 8 === 0) out.push(0);
      out[out.length - 1]! |= ((value >>> i) & 1) << (at % 8);
    }
  return Buffer.from(out);
}
/** A simple prefix code with one symbol: read with no bits. */
const one = (symbol: number): Field[] =>
  symbol < 2
    ? [
        [1, 1],
        [0, 1],
        [0, 1],
        [symbol, 1],
      ]
    : [
        [1, 1],
        [0, 1],
        [1, 1],
        [symbol, 8],
      ];
/** Green, red, blue, alpha and distance codes of one symbol each: opaque black. */
const BLACK: Field[] = [...one(0), ...one(0), ...one(0), ...one(255), ...one(0)];
/** A VP8L header and image stream: by default no transform, no colour cache, one group, all black. */
function lossless(width: number, height: number, fields: Field[] = [[0, 3], ...BLACK]): Buffer {
  const head = Buffer.alloc(5);
  head[0] = 0x2f;
  head.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 1);
  return Buffer.concat([head, packBits(fields)]);
}
/** A bitstream chunk: a whole VP8L image, or a VP8 header with a few filler bytes. */
function stream(kind: "VP8 " | "VP8L", width: number, height: number): Buffer {
  if (kind === "VP8 ") {
    // Key frame, version 0, shown, first partition of 1 byte.
    const data = Buffer.alloc(14);
    data.set([0x30, 0, 0, 0x9d, 0x01, 0x2a]);
    data.writeUInt16LE(width, 6);
    data.writeUInt16LE(height, 8);
    return riffChunk(kind, data);
  }
  return riffChunk(kind, lossless(width, height));
}
function vp8x(width: number, height: number): Buffer {
  const data = Buffer.alloc(10);
  data.writeUIntLE(width - 1, 4, 3);
  data.writeUIntLE(height - 1, 7, 3);
  return riffChunk("VP8X", data);
}
function webp(kind: "VP8 " | "VP8L" | "VP8X", width: number, height: number): Buffer {
  return kind === "VP8X"
    ? riff(vp8x(width, height), stream("VP8L", width, height))
    : riff(stream(kind, width, height));
}
const b64 = (bytes: Buffer) => bytes.toString("base64");

describe("readLogo", () => {
  it("reads a whole PNG and its size", () => {
    const logo = readLogo("image/png", b64(png(462, 75)));
    expect(logo).toMatchObject({ mediaType: "image/png", width: 462, height: 75 });
    expect(logo?.bytes.equals(png(462, 75))).toBe(true);
  });

  it.each(["VP8 ", "VP8L", "VP8X"] as const)("reads the size of a WebP with %s", (kind) => {
    expect(readLogo("image/webp", b64(webp(kind, 75, 77)))).toMatchObject({
      mediaType: "image/webp",
      width: 75,
      height: 77,
    });
  });

  it("refuses SVG, a JPEG type and a type that does not match the bytes", () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
    expect(readLogo("image/svg+xml", b64(svg))).toBeUndefined();
    expect(readLogo("image/png", b64(svg))).toBeUndefined();
    expect(readLogo("image/jpeg", b64(png(1, 1)))).toBeUndefined();
    expect(readLogo("image/webp", b64(png(1, 1)))).toBeUndefined();
    expect(readLogo("image/png", b64(webp("VP8L", 1, 1)))).toBeUndefined();
  });

  it("refuses a cut file, a PNG without image data and a WebP whose RIFF size lies", () => {
    const whole = png(2, 2);
    expect(readLogo("image/png", b64(whole.subarray(0, whole.length - 4)))).toBeUndefined();
    const noData = Buffer.concat([whole.subarray(0, 33), chunk("IEND", Buffer.alloc(0))]);
    expect(readLogo("image/png", b64(noData))).toBeUndefined();
    const lying = webp("VP8X", 2, 2);
    lying.writeUInt32LE(lying.readUInt32LE(4) + 4, 4);
    expect(readLogo("image/webp", b64(lying))).toBeUndefined();
  });

  it("refuses a PNG whose image data is corrupt, though its chunks and CRCs are whole", () => {
    // Codex on #1217: IDAT was taken without reading it.
    const raw = Buffer.alloc(scanlineBytes(2, 2));
    const head = ihdr(2, 2);
    const corrupt = deflateSync(raw);
    corrupt[3] = corrupt[3]! ^ 0xff;
    expect(readLogo("image/png", b64(pngOf(head, chunk("IDAT", corrupt))))).toBeUndefined();
    const noise = Buffer.from("not a zlib stream at all", "latin1");
    expect(readLogo("image/png", b64(pngOf(head, chunk("IDAT", noise))))).toBeUndefined();
    // Bad Adler-32 at the end of the zlib stream.
    const adler = deflateSync(raw);
    adler[adler.length - 1] = adler[adler.length - 1]! ^ 0x01;
    expect(readLogo("image/png", b64(pngOf(head, chunk("IDAT", adler))))).toBeUndefined();
    // Bytes between the end of the deflate stream and the Adler-32.
    const whole = deflateSync(raw);
    const trailing = Buffer.concat([
      whole.subarray(0, -4),
      Buffer.from([0, 0]),
      whole.subarray(-4),
    ]);
    expect(readLogo("image/png", b64(pngOf(head, chunk("IDAT", trailing))))).toBeUndefined();
    // A zlib header that asks for a preset dictionary.
    const dict = Buffer.from(whole);
    dict[1] = 0xbb; // 0x78bb: FDICT set, header check still a multiple of 31.
    expect(readLogo("image/png", b64(pngOf(head, chunk("IDAT", dict))))).toBeUndefined();
    expect(readLogo("image/png", b64(pngOf(head, chunk("IDAT", whole))))).toMatchObject({
      width: 2,
    });
  });

  it("refuses PNG image data shorter or longer than its header says, or with a bad filter", () => {
    const head = ihdr(2, 2);
    const short = deflateSync(Buffer.alloc(scanlineBytes(2, 2) - 1));
    const long = deflateSync(Buffer.alloc(scanlineBytes(2, 2) + 1));
    expect(readLogo("image/png", b64(pngOf(head, chunk("IDAT", short))))).toBeUndefined();
    expect(readLogo("image/png", b64(pngOf(head, chunk("IDAT", long))))).toBeUndefined();
    const filtered = Buffer.alloc(scanlineBytes(2, 2));
    filtered[scanlineBytes(2, 1)] = 5;
    expect(
      readLogo("image/png", b64(pngOf(head, chunk("IDAT", deflateSync(filtered))))),
    ).toBeUndefined();
    filtered[scanlineBytes(2, 1)] = 4;
    expect(
      readLogo("image/png", b64(pngOf(head, chunk("IDAT", deflateSync(filtered))))),
    ).toMatchObject({ width: 2, height: 2 });
  });

  it("refuses a PNG chunk whose CRC does not match", () => {
    const whole = png(2, 2);
    whole[whole.length - 13] = whole[whole.length - 13]! ^ 0x01;
    expect(readLogo("image/png", b64(whole))).toBeUndefined();
  });

  it("refuses an IHDR PNG does not allow", () => {
    for (const shape of [{ depth: 3 }, { colour: 5 }, { colour: 2, depth: 4 }, { interlace: 2 }]) {
      expect(readLogo("image/png", b64(png(2, 2, shape)))).toBeUndefined();
    }
  });

  it("reads image data split over IDAT chunks in one run, and an interlaced PNG", () => {
    const data = deflateSync(Buffer.alloc(scanlineBytes(3, 3)));
    const head = ihdr(3, 3);
    const split = [chunk("IDAT", data.subarray(0, 4)), chunk("IDAT", data.subarray(4))];
    expect(readLogo("image/png", b64(pngOf(head, ...split)))).toMatchObject({ width: 3 });
    const apart = [split[0]!, chunk("tEXt", Buffer.from("a\0b")), split[1]!];
    expect(readLogo("image/png", b64(pngOf(head, ...apart)))).toBeUndefined();
    expect(readLogo("image/png", b64(png(9, 5, { interlace: 1 })))).toMatchObject({
      width: 9,
      height: 5,
    });
    // Adam7 data read as if it were not interlaced is the wrong length.
    const adam7 = deflateSync(Buffer.alloc(scanlineBytes(9, 5, { interlace: 1 })));
    expect(readLogo("image/png", b64(pngOf(ihdr(9, 5), chunk("IDAT", adam7))))).toBeUndefined();
  });

  it("reads a palette PNG only with its palette", () => {
    const shape = { colour: 3, depth: 2 };
    const data = chunk("IDAT", deflateSync(Buffer.alloc(scanlineBytes(4, 4, shape))));
    const head = ihdr(4, 4, shape);
    expect(readLogo("image/png", b64(pngOf(head, data)))).toBeUndefined();
    expect(
      readLogo("image/png", b64(pngOf(head, chunk("PLTE", Buffer.alloc(12)), data))),
    ).toMatchObject({ width: 4 });
    // More entries than two bits can index.
    expect(
      readLogo("image/png", b64(pngOf(head, chunk("PLTE", Buffer.alloc(15)), data))),
    ).toBeUndefined();
  });

  it("refuses a WebP without image data: a VP8X header alone, a bare bitstream header, an animation", () => {
    // Codex on #1214: a 30-byte VP8X-only file was taken as a 1x1 logo.
    const headerOnly = riff(vp8x(1, 1));
    expect(headerOnly.length).toBe(30);
    expect(readLogo("image/webp", b64(headerOnly))).toBeUndefined();
    const bare = Buffer.alloc(10);
    bare.set([0, 0, 0, 0x9d, 0x01, 0x2a]);
    bare.writeUInt16LE(1, 6);
    bare.writeUInt16LE(1, 8);
    expect(readLogo("image/webp", b64(riff(riffChunk("VP8 ", bare))))).toBeUndefined();
    const anim = riff(vp8x(1, 1), riffChunk("ANIM", Buffer.alloc(6)), stream("VP8L", 1, 1));
    expect(readLogo("image/webp", b64(anim))).toBeUndefined();
    expect(readLogo("image/webp", b64(riff(vp8x(2, 2), stream("VP8L", 1, 1))))).toBeUndefined();
    expect(
      readLogo("image/webp", b64(riff(vp8x(1, 1), stream("VP8L", 1, 1), stream("VP8 ", 1, 1)))),
    ).toBeUndefined();
    expect(readLogo("image/webp", b64(riff(stream("VP8L", 1, 1), vp8x(1, 1))))).toBeUndefined();
  });

  it("refuses a WebP whose bitstream header no decoder takes", () => {
    // Codex on #1226: a 30-byte VP8L with version bits 7 and zero-filled data was taken as 1x1.
    const versioned = Buffer.alloc(10);
    versioned[0] = 0x2f;
    versioned.writeUInt32LE((7 << 29) >>> 0, 1);
    const damaged = riff(riffChunk("VP8L", versioned));
    expect(damaged.length).toBe(30);
    expect(readLogo("image/webp", b64(damaged))).toBeUndefined();
    // Version bits on an otherwise whole image.
    const whole = lossless(1, 1);
    whole.writeUInt32LE(1 << 29, 1);
    expect(readLogo("image/webp", b64(riff(riffChunk("VP8L", whole))))).toBeUndefined();
    const hint = lossless(1, 1);
    hint.writeUInt32LE(1 << 28, 1); // the alpha bit alone is fine
    expect(readLogo("image/webp", b64(riff(riffChunk("VP8L", hint))))).toMatchObject({
      width: 1,
      height: 1,
    });
    // VP8: an inter frame, version 4, a hidden frame, an empty or too long first partition.
    const lossy = (tag: number, start = [0x9d, 0x01, 0x2a]) => {
      const data = Buffer.alloc(14);
      data.writeUIntLE(tag, 0, 3);
      data.set(start, 3);
      data.writeUInt16LE(1, 6);
      data.writeUInt16LE(1, 8);
      return riff(riffChunk("VP8 ", data));
    };
    expect(readLogo("image/webp", b64(lossy(0x30)))).toMatchObject({ width: 1, height: 1 });
    // Version 3 with a first partition of 3 bytes still leaves token data.
    expect(readLogo("image/webp", b64(lossy((3 << 5) | 0x10 | 6)))).toMatchObject({ width: 1 });
    for (const tag of [0x31, 0x38, 0x20, 0x10, (4 << 5) | 0x10])
      expect(readLogo("image/webp", b64(lossy(tag)))).toBeUndefined();
    expect(readLogo("image/webp", b64(lossy(0x30, [0x9d, 0x01, 0x2b])))).toBeUndefined();
    // A VP8X header that says animation, even without ANIM chunks.
    const animated = vp8x(1, 1);
    animated[8] = 0x02;
    expect(readLogo("image/webp", b64(riff(animated, stream("VP8L", 1, 1))))).toBeUndefined();
  });

  // Encoded by libwebp (Pillow) from an invented 6 by 5 gradient with some alpha.
  const LIBWEBP_LOSSLESS =
    "UklGRkYAAABXRUJQVlA4TDkAAAAvBQABELmM6H/sIqL/AUVt20D5mD/oHRjEginuj2OTICBJeh4+V5u2ATPZKZcUGAFG/flBDwbdFwAA";
  const LIBWEBP_LOSSY_ALPHA =
    "UklGRnAAAABXRUJQVlA4WAoAAAAQAAAABQAABAAAQUxQSBIAAAABD/DA/4iIICRIQ5nqBiP6H85WUDggOAAAALABAJ0BKgYABQACgEIlsAJ0APSH+lwA/vqgb/F01o+9eh3gFqIxsa/+XJviS//VtW/8evWb27AA";
  /** The RIFF chunks of a WebP, each with its header and padding. */
  function chunksOf(file: Buffer): Buffer[] {
    const chunks: Buffer[] = [];
    for (let at = 12; at < file.length;) {
      const size = file.readUInt32LE(at + 4);
      chunks.push(file.subarray(at, at + 8 + size + (size % 2)));
      at += 8 + size + (size % 2);
    }
    return chunks;
  }
  /** Green code {0, 1} of one bit each, then one-symbol red, blue, alpha and distance. */
  const TWO_GREENS: Field[] = [[1, 1], [1, 1], [0, 1], [0, 1], [1, 8], ...BLACK.slice(4)];

  it("takes WebP files libwebp wrote, lossless and lossy with an alpha plane", () => {
    expect(readLogo("image/webp", LIBWEBP_LOSSLESS)).toMatchObject({ width: 6, height: 5 });
    expect(readLogo("image/webp", LIBWEBP_LOSSY_ALPHA)).toMatchObject({ width: 6, height: 5 });
    // One bit a pixel, every pixel there.
    const pixels: Field[] = Array.from({ length: 64 }, (_, i) => [i % 2, 1] as const);
    const bits = lossless(8, 8, [[0, 3], ...TWO_GREENS, ...pixels]);
    expect(readLogo("image/webp", b64(riff(riffChunk("VP8L", bits))))).toMatchObject({ width: 8 });
    // A colour cache of 11 bits widens the green alphabet; one transform of each kind may come once.
    const cached = lossless(2, 2, [[0, 1], [1, 1], [11, 4], [0, 1], ...BLACK]);
    expect(readLogo("image/webp", b64(riff(riffChunk("VP8L", cached))))).toMatchObject({
      width: 2,
    });
    const green = lossless(2, 2, [[1, 1], [2, 2], [0, 3], ...BLACK]);
    expect(readLogo("image/webp", b64(riff(riffChunk("VP8L", green))))).toMatchObject({ width: 2 });
  });

  it("refuses a VP8L whose image data no decoder takes (codex on #1227)", () => {
    // A valid header and zero bytes: every prefix code has no symbol.
    expect(readLogo("image/webp", "UklGRhYAAABXRUJQVlA4TAkAAAAvAAAAAAAAAAAA")).toBeUndefined();
    const refused = (width: number, height: number, fields: Field[]) =>
      expect(
        readLogo("image/webp", b64(riff(riffChunk("VP8L", lossless(width, height, fields))))),
      ).toBeUndefined();
    // The image data runs out two bytes early (libwebp would also read the RIFF
    // padding byte after a chunk of odd size; this one is even).
    const pixels: Field[] = Array.from({ length: 48 }, (_, i) => [i % 2, 1] as const);
    refused(8, 8, [[0, 3], ...TWO_GREENS, ...pixels]);
    // A distance code whose one symbol is past its 40-symbol alphabet.
    refused(1, 1, [[0, 3], ...BLACK.slice(0, -4), ...one(40)]);
    // Coded lengths 1 and 2 leave a quarter of the codes unused.
    refused(1, 1, [
      [0, 3],
      [0, 1],
      [0, 4],
      [0, 3],
      [0, 3],
      [1, 3],
      [2, 3],
    ]);
    // Green 256 alone: a back reference before the first pixel. Its lengths are
    // coded with {1, 18}: 138 and 118 zeros, a one, 23 zeros.
    const backFirst: Field[] = [
      [0, 1],
      [0, 4],
      [0, 3],
      [1, 3],
      [0, 3],
      [1, 3],
      [0, 1],
      [1, 1],
      [127, 7],
      [1, 1],
      [107, 7],
      [0, 1],
      [1, 1],
      [12, 7],
    ];
    refused(2, 2, [[0, 3], ...backFirst, ...BLACK.slice(4)]);
    // The same transform twice, and a colour cache of 12 bits.
    refused(2, 2, [[1, 1], [2, 2], [1, 1], [2, 2], [0, 3], ...BLACK]);
    refused(2, 2, [[0, 1], [1, 1], [12, 4], [0, 1], ...BLACK]);
    // The libwebp file with its lossless data cut by a byte, sizes kept true.
    const file = Buffer.from(LIBWEBP_LOSSLESS, "base64");
    const data = chunksOf(file)[0]!.subarray(8, 8 + file.readUInt32LE(16) - 1);
    expect(readLogo("image/webp", b64(riff(riffChunk("VP8L", data))))).toBeUndefined();
  });

  it("refuses an alpha plane no decoder takes, or one out of place", () => {
    const [head, alpha, frame] = chunksOf(Buffer.from(LIBWEBP_LOSSY_ALPHA, "base64"));
    expect(readLogo("image/webp", b64(riff(head!, alpha!, frame!)))).toMatchObject({ width: 6 });
    const zeroed = Buffer.from(alpha!);
    zeroed.fill(0, 9);
    expect(readLogo("image/webp", b64(riff(head!, zeroed, frame!)))).toBeUndefined();
    expect(readLogo("image/webp", b64(riff(head!, frame!, alpha!)))).toBeUndefined();
    expect(readLogo("image/webp", b64(riff(head!, alpha!, alpha!, frame!)))).toBeUndefined();
    // Raw alpha needs a byte a pixel; method 2 and reserved bits are refused.
    const raw = (bytes: number, header = 0) =>
      riff(
        head!,
        riffChunk("ALPH", Buffer.concat([Buffer.from([header]), Buffer.alloc(bytes)])),
        frame!,
      );
    expect(readLogo("image/webp", b64(raw(30)))).toMatchObject({ width: 6, height: 5 });
    for (const file of [raw(29), raw(30, 2), raw(30, 0x40)])
      expect(readLogo("image/webp", b64(file))).toBeUndefined();
    // Preprocessing 1 (cwebp -alpha_q under 100) is taken, as libwebp takes it;
    // 2 and 3 are not.
    expect(readLogo("image/webp", b64(raw(30, 0x10)))).toMatchObject({ width: 6, height: 5 });
    const levelled = Buffer.from(alpha!);
    levelled[8]! |= 0x10;
    expect(readLogo("image/webp", b64(riff(head!, levelled, frame!)))).toMatchObject({ width: 6 });
    for (const file of [raw(30, 0x20), raw(30, 0x30)])
      expect(readLogo("image/webp", b64(file))).toBeUndefined();
    // Alpha belongs to a lossy frame only.
    const vp8x6x5 = vp8x(6, 5);
    expect(
      readLogo("image/webp", b64(riff(vp8x6x5, alpha!, stream("VP8L", 6, 5)))),
    ).toBeUndefined();
  });

  it("refuses a VP8 frame whose partitions do not fit its chunk", () => {
    // First partition 00 03 00: a frame header with every flag 0 and eight
    // partitions, so seven 3-byte sizes and a last partition must follow.
    const frame = (after: number) => {
      const data = Buffer.alloc(13 + after);
      data.set([0x70, 0, 0, 0x9d, 0x01, 0x2a, 1, 0, 1, 0, 0x00, 0x03, 0x00]);
      return riff(riffChunk("VP8 ", data));
    };
    for (const after of [1, 21]) expect(readLogo("image/webp", b64(frame(after)))).toBeUndefined();
    // Layout only: libwebp would still read the empty token partitions.
    expect(readLogo("image/webp", b64(frame(22)))).toMatchObject({ width: 1, height: 1 });
  });

  it("reads the largest VP8L quickly: pixels that cost no bits are skipped by tile", () => {
    // 4096 by 4096 in 4 by 4 tiles: tile 0 is black, every other tile copies
    // the pixel to its left, one pixel at a time, with no bits.
    const tiles: Field[] = Array.from(
      { length: 1024 * 1024 },
      (_, i) => [i === 0 ? 0 : 1, 1] as const,
    );
    const copyLeft: Field[] = [...one(0), ...one(0), ...one(0), ...one(0), ...one(1)];
    const green256: Field[] = [
      [0, 1],
      [0, 4],
      [0, 3],
      [1, 3],
      [0, 3],
      [1, 3],
      [0, 1],
      [1, 1],
      [127, 7],
      [1, 1],
      [107, 7],
      [0, 1],
      [1, 1],
      [12, 7],
    ];
    const fields: Field[] = [
      [0, 1],
      [0, 1],
      [1, 1],
      [0, 3],
      [0, 1],
      ...TWO_GREENS,
      ...tiles,
      ...BLACK,
      ...green256,
      ...copyLeft.slice(4),
    ];
    const file = riff(riffChunk("VP8L", lossless(4096, 4096, fields)));
    expect(file.length).toBeLessThan(LOGO_MAX_BYTES);
    const started = performance.now();
    expect(readLogo("image/webp", b64(file))).toMatchObject({ width: 4096, height: 4096 });
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it("refuses a lossy frame over 4096 pixels before reading its alpha plane", () => {
    // VP8X and VP8 of 16383 by 16383 with a lossless alpha plane of a tile map
    // (tile bits 2) and one-symbol codes: no bits, but a pixel walk of the whole
    // frame were it read. The frame size is refused first.
    const side = 16383;
    const alphaPlane = Buffer.concat([
      Buffer.from([1]),
      packBits([[0, 1], [0, 1], [1, 1], [0, 3], [0, 1], ...BLACK, ...BLACK]),
    ]);
    const frame = (width: number, height: number) => {
      const data = Buffer.alloc(13 + 22);
      data.set([0x70, 0, 0, 0x9d, 0x01, 0x2a]);
      data.writeUInt16LE(width, 6);
      data.writeUInt16LE(height, 8);
      data.set([0x00, 0x03, 0x00], 10);
      return riffChunk("VP8 ", data);
    };
    const file = riff(vp8x(side, side), riffChunk("ALPH", alphaPlane), frame(side, side));
    expect(file.length).toBeLessThan(100);
    const started = performance.now();
    expect(readLogo("image/webp", b64(file))).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(250);
    // The same layout at a size a logo may have is read and taken.
    const small = riff(vp8x(4, 4), riffChunk("ALPH", alphaPlane), frame(4, 4));
    expect(readLogo("image/webp", b64(small))).toMatchObject({ width: 4, height: 4 });
    // A bare VP8 frame of side 0 or over 4096 is refused as well.
    for (const [w, h] of [
      [0, 1],
      [1, 0],
      [4097, 1],
      [1, 4097],
    ] as const)
      expect(readLogo("image/webp", b64(riff(frame(w, h))))).toBeUndefined();
  });

  it("refuses a side of 0 or over 4096 pixels and takes 4096", () => {
    expect(readLogo("image/png", b64(png(0, 1)))).toBeUndefined();
    expect(readLogo("image/png", b64(png(4097, 1)))).toBeUndefined();
    expect(readLogo("image/webp", b64(webp("VP8X", 1, 4097)))).toBeUndefined();
    expect(readLogo("image/png", b64(png(4096, 4096, { depth: 1, colour: 0 })))).toMatchObject({
      width: 4096,
      height: 4096,
    });
  });

  it("bounds what the image data inflates to: the worst case fits in 256 KiB and is refused", () => {
    // 4096 by 4096 RGBA at 16 bits: 134 MB of scanlines in about 130 KB of PNG.
    const worst = png(4096, 4096, { depth: 16, colour: 6 });
    expect(worst.length).toBeLessThan(LOGO_MAX_BYTES);
    expect(scanlineBytes(4096, 4096, { depth: 16, colour: 6 })).toBe(134_221_824);
    expect(readLogo("image/png", b64(worst))).toBeUndefined();
    // The edge: 4096 by 4096 grey at 8 bits is exactly the limit and is taken,
    // 2048 by 2048 RGBA at 8 bits is under it, one more column is over it.
    expect(scanlineBytes(4096, 4096, { colour: 0 })).toBe(LOGO_MAX_SCANLINE_BYTES);
    expect(readLogo("image/png", b64(png(4096, 4096, { colour: 0 })))).toMatchObject({
      width: 4096,
      height: 4096,
    });
    expect(readLogo("image/png", b64(png(2048, 2048)))).toMatchObject({ width: 2048 });
    expect(scanlineBytes(2049, 2048)).toBeGreaterThan(LOGO_MAX_SCANLINE_BYTES);
    expect(readLogo("image/png", b64(png(2049, 2048)))).toBeUndefined();
    // Interlaced scanlines count their extra filter bytes against the same limit.
    expect(scanlineBytes(4096, 4096, { colour: 0, interlace: 1 })).toBeGreaterThan(
      LOGO_MAX_SCANLINE_BYTES,
    );
    expect(
      readLogo("image/png", b64(png(4096, 4096, { colour: 0, interlace: 1 }))),
    ).toBeUndefined();
  });

  it("refuses more than 256 KiB", () => {
    const base = png(1, 1);
    const pad = chunk("tEXt", Buffer.alloc(LOGO_MAX_BYTES - base.length - 11));
    const big = Buffer.concat([base.subarray(0, 33), pad, base.subarray(33)]);
    expect(big.length).toBe(LOGO_MAX_BYTES + 1);
    expect(readLogo("image/png", b64(big))).toBeUndefined();
    const fits = Buffer.concat([
      base.subarray(0, 33),
      chunk("tEXt", Buffer.alloc(LOGO_MAX_BYTES - base.length - 12)),
      base.subarray(33),
    ]);
    expect(fits.length).toBe(LOGO_MAX_BYTES);
    expect(readLogo("image/png", b64(fits))).toBeDefined();
  });

  it("refuses Base64 that is not the one spelling of its bytes", () => {
    const text = b64(png(1, 1));
    expect(readLogo("image/png", text.replace(/=+$/u, ""))).toBeUndefined();
    expect(readLogo("image/png", `${text.slice(0, 8)}\n${text.slice(8)}`)).toBeUndefined();
    expect(readLogo("image/png", text.replace(/[A-Z]=$/u, "B="))).toBeUndefined();
    expect(readLogo("image/png", null)).toBeUndefined();
  });
});

describe("parseBrandingBody", () => {
  const body = {
    shortLabel: "DEMO",
    universityNameHr: "Izmišljeno sveučilište",
    universityNameEn: null,
    sourceUrl: "https://primjer.invalid/znak.png",
    permissionNote: null,
    logoMediaType: "image/png",
    logoBase64: b64(png(3, 2)),
  };

  it("takes a whole body with a logo, and without one", () => {
    expect(parseBrandingBody(body)).toMatchObject({
      shortLabel: "DEMO",
      logo: { mediaType: "image/png", width: 3, height: 2 },
    });
    expect(parseBrandingBody({ ...body, logoMediaType: null, logoBase64: null })?.logo).toBeNull();
  });

  it.each([
    ["a type without bytes", { logoBase64: null }],
    ["bytes without a type", { logoMediaType: null }],
    ["a label of seven characters", { shortLabel: "SEDAMZN" }],
    ["a label with a space at its end", { shortLabel: "ERF " }],
    ["an empty name", { universityNameHr: "" }],
    ["a source that is not https", { sourceUrl: "http://primjer.invalid/" }],
    ["an SVG", { logoMediaType: "image/svg+xml" }],
    ["an unknown key", { institutionId: "00000000-0000-4000-8000-00000000000b" }],
  ])("refuses %s", (_, patch) => {
    expect(parseBrandingBody({ ...body, ...patch })).toBeUndefined();
  });

  it("refuses a missing key, an array and null", () => {
    const missing: Record<string, unknown> = { ...body };
    delete missing.permissionNote;
    expect(parseBrandingBody(missing)).toBeUndefined();
    expect(parseBrandingBody([body])).toBeUndefined();
    expect(parseBrandingBody(null)).toBeUndefined();
  });
});
