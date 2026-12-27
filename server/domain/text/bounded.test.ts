// The bound itself; that callers keep to it is in their own tests. Invented text only.
import { describe, expect, it, vi } from "vitest";

import { bounded, isBounded, MAX_COMBINING_MARKS, nfcOf, TextOutOfBounds } from "./index.ts";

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
});
