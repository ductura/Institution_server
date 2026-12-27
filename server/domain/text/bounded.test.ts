// The bound itself; that callers keep to it is in their own tests. Invented text only.
import { describe, expect, it, vi } from "vitest";

import {
  bounded,
  isBounded,
  MAX_COMBINING_MARKS,
  nfcInParts,
  nfcOf,
  TextOutOfBounds,
} from "./index.ts";

const ACUTE = "\u0301";
const MOST = ACUTE.repeat(MAX_COMBINING_MARKS);

describe("bounded text", () => {
  it("is given back as it was written", () => {
    for (const text of ["", "Šuma", "S\u030cuma", `x${MOST}`, `${MOST}x${MOST}`]) {
      expect(isBounded(text)).toBe(true);
      expect(bounded(text)).toBe(text);
      expect(nfcOf(text)).toBe(text.normalize("NFC"));
    }
  });

  it("is refused one mark above the bound, before it is normalized", () => {
    const spy = vi.spyOn(String.prototype, "normalize");
    expect(isBounded(`x${MOST}${ACUTE}y`)).toBe(false);
    expect(() => nfcOf(`x${MOST}${ACUTE}y`)).toThrow(TextOutOfBounds);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("counts marks, not UTF-16 units", () => {
    const wide = "\u{1d165}";
    expect(bounded(wide.repeat(MAX_COMBINING_MARKS))).toHaveLength(2 * MAX_COMBINING_MARKS);
    expect(() => bounded(wide.repeat(MAX_COMBINING_MARKS + 1))).toThrow(TextOutOfBounds);
  });

  it.each([
    ["one letter", "\u{16d68}"],
    ["two letters in turn", "\u1161\u{16d68}"],
  ])("counts letters that join the one before them (%s)", (_name, letters) => {
    const most = letters.repeat(MAX_COMBINING_MARKS / [...letters].length);
    expect(bounded(`x${most}`)).toBe(`x${most}`);
    expect(() => bounded(`x${most}\u{16d68}`)).toThrow(TextOutOfBounds);
  });

  it("takes ordinary Korean text written in parts", () => {
    const text = "\ud55c\uad6d\uc5b4 \ubb38\uc7a5. ".repeat(MAX_COMBINING_MARKS);
    expect(nfcOf(text.normalize("NFD"))).toBe(text);
  });
});

describe("text in NFC that is never refused", () => {
  it("is the NFC of a text within the bound", () => {
    for (const text of ["", "S\u030cuma", `x${MOST}`, `${MOST}x${MOST}`, "\u1112\u1161\u11ab"]) {
      expect(nfcInParts(text)).toBe(text.normalize("NFC"));
    }
  });

  it("keeps every character of a longer text and what stands around it", () => {
    const long = MOST.repeat(3);
    expect(nfcInParts(`S\u030cx${long}c\u030c`)).toBe(`Šx${long}č`);
  });
});
