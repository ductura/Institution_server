// SRV-USTANOVA-ZNAK: the bitstream of a WebP logo is read the way libwebp
// reads it before the logo is taken, so a file whose header is right but whose
// image data no decoder takes is refused (codex on #1227: a VP8L of a valid
// header and zero bytes was taken as a 1x1 logo). A lossless (VP8L) stream and
// a lossless alpha plane (ALPH) are read through to their last pixel without
// keeping the pixels; for a lossy (VP8) frame the partitions must lie inside
// the chunk as libwebp's ParsePartitions lays them out. Lossy token data is not
// read: libwebp decodes any bytes there unless they run out, and reading them
// needs the whole VP8 decoder and its probability tables.

class Corrupt extends Error {}

/** Bits read least significant first, as VP8L packs them; reading past `end` is corrupt. */
class Bits {
  private readonly bytes: Uint8Array;
  private at: number;
  private readonly end: number;
  constructor(bytes: Uint8Array, start: number, end: number) {
    this.bytes = bytes;
    this.at = start * 8;
    this.end = end * 8;
  }
  bit(): number {
    if (this.at >= this.end) throw new Corrupt();
    const bit = (this.bytes[this.at >>> 3]! >>> (this.at & 7)) & 1;
    this.at++;
    return bit;
  }
  read(count: number): number {
    let value = 0;
    for (let i = 0; i < count; i++) value |= this.bit() << i;
    return value >>> 0;
  }
}

/**
 * A prefix code as libwebp's VP8LBuildHuffmanTable takes it: some symbol has a
 * length, and either exactly one does (read with no bits) or the lengths make
 * a complete code. Lengths are at most 15 by construction.
 */
class Code {
  readonly single: number;
  private readonly counts: Uint16Array;
  private readonly symbols: Uint16Array;
  private constructor(single: number, counts: Uint16Array, symbols: Uint16Array) {
    this.single = single;
    this.counts = counts;
    this.symbols = symbols;
  }

  /** A simple code (VP8L 3.7.2.1.1) of `first` and `second` (the same for one symbol); a symbol past the alphabet gets no length, as in libwebp. */
  static simple(first: number, second: number, alphabet: number): Code {
    const low = Math.min(first, second);
    const high = Math.max(first, second);
    if (low >= alphabet) throw new Corrupt();
    if (high >= alphabet || low === high) return Code.one(low);
    const counts = new Uint16Array(16);
    counts[1] = 2;
    return new Code(-1, counts, Uint16Array.of(low, high));
  }

  private static readonly ones = new Map<number, Code>();
  /** The code of one symbol, read with no bits; shared, as it holds no state. */
  static one(symbol: number): Code {
    let code = Code.ones.get(symbol);
    if (code === undefined)
      Code.ones.set(symbol, (code = new Code(symbol, new Uint16Array(16), new Uint16Array(0))));
    return code;
  }

  /**
   * The code of the symbols with a length, as `[symbol, length, ...]` in
   * rising symbol order (every other symbol has none). Its cost follows the
   * symbols with a length, not the alphabet.
   */
  static of(used: readonly number[]): Code {
    if (used.length === 0) throw new Corrupt();
    if (used.length === 2) return Code.one(used[0]!);
    const counts = new Uint16Array(16);
    for (let i = 1; i < used.length; i += 2) counts[used[i]!]!++;
    let open = 1;
    for (let length = 1; length < 16; length++) {
      open = open * 2 - counts[length]!;
      if (open < 0) throw new Corrupt();
    }
    if (open !== 0) throw new Corrupt();
    const offsets = new Uint16Array(16);
    for (let length = 1; length < 15; length++)
      offsets[length + 1] = offsets[length]! + counts[length]!;
    const symbols = new Uint16Array(used.length / 2);
    for (let i = 0; i < used.length; i += 2) symbols[offsets[used[i + 1]!]!++] = used[i]!;
    return new Code(-1, counts, symbols);
  }

  /** The next symbol: canonical codes, first bit read is the code's highest. */
  next(bits: Bits): number {
    if (this.single >= 0) return this.single;
    let code = 0;
    let first = 0;
    let index = 0;
    for (let length = 1; length < 16; length++) {
      code |= bits.bit();
      const count = this.counts[length]!;
      if (code - first < count) return this.symbols[index + code - first]!;
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Corrupt();
  }
}

const CODE_LENGTH_ORDER = [17, 18, 0, 1, 2, 3, 4, 5, 16, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];

/** One prefix code over `alphabet` symbols, simple or with coded lengths (VP8L 3.7.2.1). */
function readCode(bits: Bits, alphabet: number): Code {
  if (bits.bit()) {
    const two = bits.bit();
    const first = bits.read(bits.bit() ? 8 : 1);
    return Code.simple(first, two ? bits.read(8) : first, alphabet);
  }
  const lengthLengths = new Uint8Array(19);
  const count = bits.read(4) + 4;
  for (let i = 0; i < count; i++) lengthLengths[CODE_LENGTH_ORDER[i]!] = bits.read(3);
  const lengthCode = Code.of(
    [...lengthLengths].flatMap((length, symbol) => (length > 0 ? [symbol, length] : [])),
  );
  let left = alphabet;
  if (bits.bit()) {
    left = bits.read(2 + 2 * bits.read(3)) + 2;
    if (left > alphabet) throw new Corrupt();
  }
  const used: number[] = [];
  let previous = 8;
  for (let symbol = 0; symbol < alphabet && left-- > 0;) {
    const length = lengthCode.next(bits);
    if (length < 16) {
      if (length !== 0) used.push(symbol, (previous = length));
      symbol++;
      continue;
    }
    const repeat = bits.read([2, 3, 7][length - 16]!) + [3, 3, 11][length - 16]!;
    if (symbol + repeat > alphabet) throw new Corrupt();
    if (length === 16) for (let i = 0; i < repeat; i++) used.push(symbol + i, previous);
    symbol += repeat;
  }
  return Code.of(used);
}

/** A length or distance from its prefix symbol and extra bits (VP8L 5.2.2). */
function lz77(bits: Bits, symbol: number): number {
  if (symbol < 4) return symbol + 1;
  const extra = (symbol - 2) >>> 1;
  return ((2 + (symbol & 1)) << extra) + bits.read(extra) + 1;
}

/** The 120 short distance codes as (y << 4) | (8 - x), from the VP8L specification. */
const PLANE = [
  0x18, 0x07, 0x17, 0x19, 0x28, 0x06, 0x27, 0x29, 0x16, 0x1a, 0x26, 0x2a, 0x38, 0x05, 0x37, 0x39,
  0x15, 0x1b, 0x36, 0x3a, 0x25, 0x2b, 0x48, 0x04, 0x47, 0x49, 0x14, 0x1c, 0x35, 0x3b, 0x46, 0x4a,
  0x24, 0x2c, 0x58, 0x45, 0x4b, 0x34, 0x3c, 0x03, 0x57, 0x59, 0x13, 0x1d, 0x56, 0x5a, 0x23, 0x2d,
  0x44, 0x4c, 0x55, 0x5b, 0x33, 0x3d, 0x68, 0x02, 0x67, 0x69, 0x12, 0x1e, 0x66, 0x6a, 0x22, 0x2e,
  0x54, 0x5c, 0x43, 0x4d, 0x65, 0x6b, 0x32, 0x3e, 0x78, 0x01, 0x77, 0x79, 0x53, 0x5d, 0x11, 0x1f,
  0x64, 0x6c, 0x42, 0x4e, 0x76, 0x7a, 0x21, 0x2f, 0x75, 0x7b, 0x31, 0x3f, 0x63, 0x6d, 0x52, 0x5e,
  0x00, 0x74, 0x7c, 0x41, 0x4f, 0x10, 0x20, 0x62, 0x6e, 0x30, 0x73, 0x7d, 0x51, 0x5f, 0x40, 0x72,
  0x7e, 0x61, 0x6f, 0x50, 0x71, 0x7f, 0x60, 0x70,
];

function distance(width: number, code: number): number {
  if (code > PLANE.length) return code - PLANE.length;
  const plane = PLANE[code - 1]!;
  return Math.max(1, (plane >>> 4) * width + 8 - (plane & 0x0f));
}

const tiles = (size: number, bits: number) => (size + (1 << bits) - 1) >>> bits;

/**
 * Reads the coded pixels of a `width` by `height` image (VP8L 5): colour cache,
 * the prefix codes (in groups by tile for the main image), then every pixel.
 * A back reference may not reach before the first pixel or past the last, as
 * in libwebp. The pixels are kept only when `keep`, for the tile map.
 */
function readPixels(
  bits: Bits,
  width: number,
  height: number,
  main: boolean,
  keep: boolean,
): Uint32Array | undefined {
  let cacheBits = 0;
  if (bits.bit()) {
    cacheBits = bits.read(4);
    if (cacheBits < 1 || cacheBits > 11) throw new Corrupt();
  }
  let tileBits = 0;
  let perRow = 0;
  let map: Uint32Array | undefined;
  let groupCount = 1;
  if (main && bits.bit()) {
    tileBits = bits.read(3) + 2;
    perRow = tiles(width, tileBits);
    map = readPixels(bits, perRow, tiles(height, tileBits), false, true)!;
    for (const pixel of map) groupCount = Math.max(groupCount, ((pixel >>> 8) & 0xffff) + 1);
  }
  const green = 256 + 24 + (cacheBits > 0 ? 1 << cacheBits : 0);
  const groups = Array.from({ length: groupCount }, () =>
    [green, 256, 256, 256, 40].map((alphabet) => readCode(bits, alphabet)),
  );
  // A pixel that costs no bits (every code read for it has one symbol and no
  // extra bits) repeats until the tile changes, so such a run is skipped whole.
  const free = groups.map(([g, r, b, a, d]) => {
    const symbol = g!.single;
    if (symbol < 0) return undefined;
    if (symbol >= 280) return { step: 1, back: 0 };
    if (symbol < 256)
      return r!.single >= 0 && b!.single >= 0 && a!.single >= 0 ? { step: 1, back: 0 } : undefined;
    if (symbol >= 256 + 4 || d!.single < 0 || d!.single >= 4) return undefined;
    return { step: symbol - 256 + 1, back: distance(width, d!.single + 1) };
  });
  const total = width * height;
  const pixels = keep ? new Uint32Array(total) : undefined;
  const cache = keep && cacheBits > 0 ? new Uint32Array(1 << cacheBits) : undefined;
  let cached = 0;
  let x = 0;
  let y = 0;
  for (let at = 0; at < total;) {
    const index =
      map === undefined ? 0 : (map[(y >>> tileBits) * perRow + (x >>> tileBits)]! >>> 8) & 0xffff;
    const [g, r, b, a, d] = groups[index]!;
    const run = keep ? undefined : free[index];
    if (run !== undefined) {
      const tile = 1 << tileBits;
      const span = map === undefined ? total - at : Math.min(width - x, tile - (x & (tile - 1)));
      const advance = Math.ceil(span / run.step) * run.step;
      if (run.back > at || advance > total - at) throw new Corrupt();
      at += advance;
      x += advance;
      y += Math.floor(x / width);
      x %= width;
      continue;
    }
    const symbol = g!.next(bits);
    let step = 1;
    if (symbol < 256) {
      const red = r!.next(bits);
      const blue = b!.next(bits);
      const alpha = a!.next(bits);
      if (pixels) pixels[at] = ((alpha << 24) | (red << 16) | (symbol << 8) | blue) >>> 0;
    } else if (symbol < 280) {
      step = lz77(bits, symbol - 256);
      const back = distance(width, lz77(bits, d!.next(bits)));
      if (back > at || step > total - at) throw new Corrupt();
      if (pixels) for (let i = at; i < at + step; i++) pixels[i] = pixels[i - back]!;
    } else if (pixels && cache) {
      for (; cached < at; cached++)
        cache[Math.imul(pixels[cached]!, 0x1e35a7bd) >>> (32 - cacheBits)] = pixels[cached]!;
      pixels[at] = cache[symbol - 280]!;
    }
    at += step;
    x += step;
    y += Math.floor(x / width);
    x %= width;
  }
  return pixels;
}

/** Transforms (main image only), then the coded pixels (VP8L 4 and 5). */
function readImage(bits: Bits, width: number, height: number): void {
  const seen = new Set<number>();
  let coded = width;
  while (bits.bit()) {
    const type = bits.read(2);
    if (seen.has(type)) throw new Corrupt();
    seen.add(type);
    if (type === 0 || type === 1) {
      const size = bits.read(3) + 2;
      readPixels(bits, tiles(coded, size), tiles(height, size), false, false);
    } else if (type === 3) {
      const colours = bits.read(8) + 1;
      readPixels(bits, colours, 1, false, false);
      coded = tiles(coded, colours > 16 ? 0 : colours > 4 ? 1 : colours > 2 ? 2 : 3);
    }
  }
  readPixels(bits, coded, height, true, false);
}

function whole(read: () => void): boolean {
  try {
    read();
    return true;
  } catch (error) {
    if (error instanceof Corrupt) return false;
    throw error;
  }
}

/**
 * Whether bytes `start` to `end` after a VP8L header hold a whole image of
 * `width` by `height` (each 1 to 4096, checked by the caller).
 */
export function losslessWhole(
  bytes: Uint8Array,
  start: number,
  end: number,
  width: number,
  height: number,
): boolean {
  return whole(() => readImage(new Bits(bytes, start, end), width, height));
}

/**
 * Whether an ALPH chunk at `start` to `end` is an alpha plane libwebp takes for
 * a `width` by `height` frame: header with reserved bits 0, method raw (one
 * byte a pixel) or lossless (a VP8L image without its header), filter 0 to 3,
 * preprocessing 0 or 1.
 */
export function alphaWhole(
  bytes: Uint8Array,
  start: number,
  end: number,
  width: number,
  height: number,
): boolean {
  if (end - start < 2) return false;
  const head = bytes[start]!;
  const method = head & 0x03;
  // Preprocessing (bits 4 and 5) is 0 or 1 (libwebp ALPHInit: at most
  // ALPHA_PREPROCESSED_LEVELS); cwebp writes 1 for -alpha_q under 100.
  if (head >>> 6 !== 0 || ((head >>> 4) & 0x03) > 1 || method > 1) return false;
  if (method === 0) return end - start - 1 >= width * height;
  return whole(() => readImage(new Bits(bytes, start + 1, end), width, height));
}

/**
 * Whether the partitions of a VP8 key frame fit its chunk as libwebp's
 * ParsePartitions lays them out: the partition count is read from the frame
 * header in the first partition (`first` bytes from `start`), the sizes of all
 * but the last follow it, and the last partition is not empty.
 */
export function lossyPartitionsFit(
  bytes: Uint8Array,
  start: number,
  first: number,
  end: number,
): boolean {
  // Boolean decoder (RFC 6386 7.3); a read past the partition reads zeros.
  let value = 0;
  let range = 255;
  let count = 0;
  let at = start;
  const limit = start + first;
  const byte = () => (at < limit ? bytes[at++]! : 0);
  value = (byte() << 8) | byte();
  const flag = (): number => {
    const split = 1 + (((range - 1) * 128) >>> 8);
    const big = split << 8;
    let bit = 0;
    if (value >= big) {
      bit = 1;
      range -= split;
      value -= big;
    } else range = split;
    while (range < 128) {
      value <<= 1;
      range <<= 1;
      if (++count === 8) {
        count = 0;
        value |= byte();
      }
    }
    return bit;
  };
  const literal = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | flag();
    return v;
  };
  /** An optional signed value: flag, then magnitude and sign. */
  const signed = (n: number) => {
    if (flag()) literal(n + 1);
  };
  // Frame header (RFC 6386 9.2 to 9.5, 19.2) up to the partition count.
  literal(2); // colour space, clamping
  if (flag()) {
    const updateMap = flag();
    if (flag()) {
      flag(); // absolute or delta
      for (let i = 0; i < 4; i++) signed(7);
      for (let i = 0; i < 4; i++) signed(6);
    }
    if (updateMap) for (let i = 0; i < 3; i++) if (flag()) literal(8);
  }
  literal(1 + 6 + 3); // filter type, level, sharpness
  if (flag() && flag()) for (let i = 0; i < 8; i++) signed(6);
  const last = (1 << literal(2)) - 1;
  // ParsePartitions: the sizes table, then every partition clamped to what is left.
  let left = end - (start + first) - 3 * last;
  if (left < 0) return false;
  for (let p = 0, sizes = start + first; p < last; p++, sizes += 3) {
    const size = bytes[sizes]! | (bytes[sizes + 1]! << 8) | (bytes[sizes + 2]! << 16);
    left -= Math.min(size, left);
  }
  return left > 0;
}
