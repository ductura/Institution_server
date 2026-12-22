import { describe, expect, it } from "vitest";
import { texToOmml } from "./omml.ts";
import { formatNumber, formatUnit, normalizeUnits } from "./si-units.ts";

// The expected TeX is the one the editor draws (WEB `formula/units.ts`): a change there needs the
// same change here, or the Word file stops matching the screen.
describe("normalizeUnits", () => {
  it.each([
    ["a = \\SI{9.81}{m/s^2}", "a = {9{,}81}\\,\\mathrm{m\\,s^{-2}}"],
    ["\\num{0.5}", "{0{,}5}"],
    ["\\unit{kg}", "\\mathrm{kg}"],
    ["\\num{1.5}\\,\\unit{m}", "{1{,}5}\\,\\mathrm{m}"],
    ["\\frac{\\SI{1}{m}}{\\SI{2}{s}}", "\\frac{{1}\\,\\mathrm{m}}{{2}\\,\\mathrm{s}}"],
  ])("writes %s as plain TeX", (tex, plain) => {
    expect(normalizeUnits(tex)).toBe(plain);
  });

  it.each(["\\frac{a}{b}", "\\SI{x}{m}", "\\SI{1}", "\\SI{1}{m/s/s}", "\\SIX{1}{m}", "\\num{1"])(
    "leaves %s as typed",
    (tex) => {
      expect(normalizeUnits(tex)).toBe(tex);
    },
  );
});

describe("formatNumber", () => {
  it.each([
    ["9.81", "9{,}81"],
    ["9,81", "9{,}81"],
    ["1234.5", "1234{,}5"],
    ["12345.5", "12\\,345{,}5"],
    ["-3", "-3"],
    ["+3", "+3"],
    ["1.5e3", "1{,}5\\cdot 10^{3}"],
    ["2E-3", "2\\cdot 10^{-3}"],
  ])("writes %s as %s", (raw, tex) => {
    expect(formatNumber(raw)).toBe(tex);
  });

  it.each(["", "abc", "1..2", "1,2,3", "\\frac{1}{2}"])("refuses %j", (raw) => {
    expect(formatNumber(raw)).toBeNull();
  });
});

describe("formatUnit", () => {
  it.each([
    ["m/s^2", "\\mathrm{m\\,s^{-2}}"],
    ["kg.m/s^2", "\\mathrm{kg\\,m\\,s^{-2}}"],
    ["N*m", "\\mathrm{N\\,m}"],
    ["m^{3}", "\\mathrm{m^{3}}"],
    ["s^-1", "\\mathrm{s^{-1}}"],
    ["%", "\\mathrm{\\%}"],
    ["°", "\\mathrm{^{\\circ}}"],
    ["µm", "\\mathrm{\\upmu m}"],
    ["Ω", "\\mathrm{\\Omega }"],
  ])("writes %s as %s", (raw, tex) => {
    expect(formatUnit(raw)).toBe(tex);
  });

  it.each(["", "m/", "m/s/s", "m^x", "\\frac{a}{b}", "m{}"])("refuses %j", (raw) => {
    expect(formatUnit(raw)).toBeNull();
  });
});

/** The characters of a formula as Word shows them, one after another. */
const shown = (xml: string | null): string | null =>
  xml === null ? null : [...xml.matchAll(/<m:t[^>]*>(.*?)<\/m:t>/g)].map((m) => m[1]).join("");

describe("units in a Word equation", () => {
  it.each([
    ["\\SI{9.81}{m/s^2}", "9,81 m s−2"],
    ["a = \\SI{9.81}{m/s^2}", "a=9,81 m s−2"],
    ["\\num{12345.5}", "12 345,5"],
    ["\\unit{kg}", "kg"],
    ["\\SI{20}{°C}", "20 °C"],
    ["\\SI{5}{µm}", "5 μm"],
    ["\\SI{5}{Ω}", "5 Ω"],
    ["\\SI{5}{%}", "5 %"],
  ])("converts %s", (tex, text) => {
    expect(shown(texToOmml(tex, false))?.replace(/\u00a0|\u2009/g, " ")).toBe(text);
  });

  it("keeps the power as a superscript object and the unit upright", () => {
    const xml = texToOmml("\\SI{9.81}{m/s^2}", false)!;
    expect(xml).toMatch(/<m:sSup><m:e>.*>s<.*<\/m:e><m:sup>.*2.*<\/m:sup><\/m:sSup>/);
    expect(xml).toContain('<m:sty m:val="p"/>');
  });

  it("gives null for a macro it cannot read, so the caller prints the LaTeX as typed", () => {
    expect(texToOmml("\\SI{x}{m}", false)).toBeNull();
    expect(texToOmml("\\SI{1}{m/s/s}", false)).toBeNull();
  });
});
