import { deflateSync } from "node:zlib";

import { describe, expect, it } from "vitest";

import { LOGO_MAX_BYTES, readLogo } from "./image.ts";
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
function png(width: number, height: number, filler = 0): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.alloc(5 + filler))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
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
/** A bitstream chunk with its header and a few filler bytes of "image data". */
function stream(kind: "VP8 " | "VP8L", width: number, height: number): Buffer {
  if (kind === "VP8 ") {
    const data = Buffer.alloc(14);
    data.set([0, 0, 0, 0x9d, 0x01, 0x2a]);
    data.writeUInt16LE(width, 6);
    data.writeUInt16LE(height, 8);
    return riffChunk(kind, data);
  }
  const data = Buffer.alloc(9);
  data[0] = 0x2f;
  data.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 1);
  return riffChunk(kind, data);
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

  it("refuses a side of 0 or over 4096 pixels and takes 4096", () => {
    expect(readLogo("image/png", b64(png(0, 1)))).toBeUndefined();
    expect(readLogo("image/png", b64(png(4097, 1)))).toBeUndefined();
    expect(readLogo("image/webp", b64(webp("VP8X", 1, 4097)))).toBeUndefined();
    expect(readLogo("image/png", b64(png(4096, 4096)))).toMatchObject({ width: 4096 });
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
