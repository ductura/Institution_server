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
  ])("%j is %s", (label, ok) => {
    expect(isPinLabel(label)).toBe(ok);
  });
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
