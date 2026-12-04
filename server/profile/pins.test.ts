// The rule of a list of pinned places (SRV-ME-PINS). That it is the contract's
// and the database's rule too is held by server/http/me-pins/rules.test.ts.
// All values are invented.
import { describe, expect, it } from "vitest";

import { isPinLabel, pinsRefusal } from "./pins.ts";

const place = (n: number) => ({ href: `/mjesto-${n}`, label: `Mjesto ${n}` });

describe("isPinLabel", () => {
  it.each([
    ["Kolegiji", true],
    ["Moj završni rad", true],
    ["ž".repeat(60), true],
    ["ž".repeat(61), false],
    ["", false],
    ["   ", false],
    ["\u00A0\u3000", false],
    ["Kole\ngiji", false],
    ["Kolegiji\u0007", false],
    ["\u202EKolegiji", false],
    ["Kole\u2028giji", false],
    ["Kolegiji\u0085", false],
    ["Kolegiji\ud800", false],
    ["\udc00Kolegiji", false],
    ["\u{1D49C}Kolegiji", true],
  ])("%j is %s", (label, ok) => {
    expect(isPinLabel(label)).toBe(ok);
  });
});

// U-01..U-03: the length is counted in code points, not UTF-16 units.
describe("isPinLabel counts code points", () => {
  const astral = "\u{1D49C}"; // MATHEMATICAL SCRIPT CAPITAL A, two UTF-16 units
  it.each([
    ["59 BMP", "a".repeat(59), true],
    ["60 BMP", "a".repeat(60), true],
    ["61 BMP", "a".repeat(61), false],
    ["59 supplementary", astral.repeat(59), true],
    ["60 supplementary", astral.repeat(60), true],
    ["61 supplementary", astral.repeat(61), false],
    ["60 mixed", (astral + "ž").repeat(30), true],
    ["61 mixed", (astral + "ž").repeat(30) + astral, false],
    // A combining accent is a code point of its own: 30 pairs are 60, 31 are 62.
    ["30 letter and accent pairs", "é".repeat(30), true],
    ["31 letter and accent pairs", "é".repeat(31), false],
  ])("%s is %s", (_name, label, ok) => {
    expect(isPinLabel(label)).toBe(ok);
  });

  it("keeps right-to-left text", () => {
    expect(isPinLabel("مكان")).toBe(true); // invented Arabic word
    expect(isPinLabel("מקום שלי")).toBe(true); // invented Hebrew
  });
});

// D-01: every Bidi_Control character is refused, wherever it stands.
describe("isPinLabel refuses bidirectional controls", () => {
  const BIDI_CONTROL = [
    0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069,
  ];
  it("lists the whole Unicode class", () => {
    const found: number[] = [];
    for (let c = 0; c <= 0x10ffff; c++) {
      if (/\p{Bidi_Control}/u.test(String.fromCodePoint(c))) found.push(c);
    }
    expect(found).toEqual(BIDI_CONTROL);
  });
  it.each(BIDI_CONTROL.map((c) => [c.toString(16), String.fromCodePoint(c)]))(
    "U+%s",
    (_hex, control) => {
      expect(isPinLabel(`${control}Kolegiji`)).toBe(false);
      expect(isPinLabel(`Kole${control}giji`)).toBe(false);
      expect(isPinLabel(`مكان${control}`)).toBe(false);
    },
  );
});

describe("pinsRefusal", () => {
  it("accepts none, one and five places", () => {
    expect(pinsRefusal({ pins: [] })).toBeNull();
    expect(pinsRefusal({ pins: [place(1)] })).toBeNull();
    expect(pinsRefusal({ pins: [1, 2, 3, 4, 5].map(place) })).toBeNull();
  });

  it.each([
    ["not an object", null],
    ["a list", [place(1)]],
    ["no pins", {}],
    ["an extra key", { pins: [], other: 1 }],
    ["pins not a list", { pins: "/kolegiji" }],
    ["a place not an object", { pins: ["/kolegiji"] }],
    ["a place with an extra key", { pins: [{ ...place(1), icon: "x" }] }],
    ["a place without a label", { pins: [{ href: "/kolegiji" }] }],
    ["an href that is a number", { pins: [{ href: 1, label: "Mjesto" }] }],
  ])("answers %s invalid_input", (_name, body) => {
    expect(pinsRefusal(body)).toBe("invalid_input");
  });

  it("answers six places too_many_pins, even when one of them is bad", () => {
    expect(pinsRefusal({ pins: [1, 2, 3, 4, 5, 6].map(place) })).toBe("too_many_pins");
    const bad = [1, 2, 3, 4, 5].map(place).concat({ href: "//x", label: "" });
    expect(pinsRefusal({ pins: bad })).toBe("too_many_pins");
  });

  it("names the first bad field", () => {
    expect(pinsRefusal({ pins: [{ href: "//x", label: "Mjesto" }] })).toBe("invalid_pin_href");
    expect(pinsRefusal({ pins: [{ href: "/x", label: " " }] })).toBe("invalid_pin_label");
    expect(pinsRefusal({ pins: [place(1), { href: "//x", label: "" }] })).toBe("invalid_pin_href");
  });
});
