/**
 * SI units in formulas (IZVOZ-WORD-SI-JEDINICE-SRV).
 *
 * Authors write `\SI{9.81}{m/s^2}`, `\num{1234.5}` or `\unit{kg.m/s^2}`. These macros belong to a
 * LaTeX package that temml does not know, so they are written out as plain TeX before a formula
 * becomes a Word equation. The rules are the same as in the editor (WEB
 * `host/editor/formula/units.ts`), so the Word file shows what the author saw on the screen. A macro
 * that cannot be read stays as typed.
 */

const THIN = "\\,";
const MACRO = /\\(SI|num|unit)(?![A-Za-z])/y;
const NUMBER = /^([+-]?)(\d+)(?:[.,](\d+))?(?:[eE]([+-]?\d+))?$/;
// A unit factor: letters (incl. micro \u00b5 or \u03bc, ohm \u03a9, degree \u00b0), optionally ^n or ^{n} with n an integer.
const FACTOR = /^([A-Za-z\u00b5\u03bc\u03a9\u00b0%]+)(?:\^(?:(-?\d+)|\{(-?\d+)\}))?$/;

/** The content of the brace group that opens at `at`, and the position after it. */
function brace(src: string, at: number): { body: string; end: number } | null {
  if (src[at] !== "{") return null;
  let depth = 0;
  for (let i = at; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}" && --depth === 0) return { body: src.slice(at + 1, i), end: i + 1 };
  }
  return null;
}

/** `12345.5` → `12\,345{,}5`; groups of three only from five digits up. Null when not a number. */
export function formatNumber(raw: string): string | null {
  const match = NUMBER.exec(raw.trim());
  if (!match) return null;
  const [, sign = "", whole = "", fraction, exponent] = match;
  const grouped = whole.length >= 5 ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, THIN) : whole;
  const mantissa = `${sign}${grouped}${fraction === undefined ? "" : `{,}${fraction}`}`;
  return exponent === undefined ? mantissa : `${mantissa}\\cdot 10^{${Number(exponent)}}`;
}

function unitName(name: string): string {
  if (name === "%") return "\\%";
  if (name === "°") return "^{\\circ}";
  return name.replace(/[\u00b5\u03bc]/g, "\\upmu ").replace(/\u03a9/g, "\\Omega ");
}

/**
 * `m/s^2` → `\mathrm{m\,s^{-2}}`; `.`, `*` and spaces multiply, one `/` divides what follows.
 * Null when unreadable.
 */
export function formatUnit(raw: string): string | null {
  const halves = raw.trim().split("/");
  if (halves.length > 2) return null;
  const parts: string[] = [];
  for (const [half, chunk] of halves.entries()) {
    const factors = chunk.split(/[.*\s]+/).filter((f) => f !== "");
    if (factors.length === 0) return null;
    for (const factor of factors) {
      const match = FACTOR.exec(factor);
      if (!match) return null;
      const name = unitName(match[1]!);
      const power = Number(match[2] ?? match[3] ?? 1) * (half === 1 ? -1 : 1);
      parts.push(power === 1 ? name : `${name}^{${power}}`);
    }
  }
  return `\\mathrm{${parts.join(THIN)}}`;
}

/** The plain TeX of the macro whose arguments start at `at`, or null when it cannot be read. */
function writeOut(macro: string, tex: string, at: number): { tex: string; end: number } | null {
  const first = brace(tex, at);
  if (!first) return null;
  if (macro === "unit") {
    const unit = formatUnit(first.body);
    return unit === null ? null : { tex: unit, end: first.end };
  }
  const number = formatNumber(first.body);
  if (number === null) return null;
  if (macro === "num") return { tex: `{${number}}`, end: first.end };
  const second = brace(tex, first.end);
  const unit = second && formatUnit(second.body);
  return second && unit !== null ? { tex: `{${number}}${THIN}${unit}`, end: second.end } : null;
}

/** The formula with every readable `\SI`, `\num` and `\unit` written out as plain TeX. */
export function normalizeUnits(tex: string): string {
  let out = "";
  for (let i = 0; i < tex.length;) {
    MACRO.lastIndex = i;
    const match = MACRO.exec(tex);
    const plain = match && writeOut(match[1]!, tex, i + match[0].length);
    if (plain) {
      out += plain.tex;
      i = plain.end;
    } else {
      out += tex[i];
      i += 1;
    }
  }
  return out;
}
