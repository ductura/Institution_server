/**
 * The numbers of a table column in the chosen form (v5 §2.38), written as in Croatian: 1.234,50.
 * The stored text is never changed; a cell that is not one number stays as typed.
 */
import type { ColumnNumberFormat } from "../../domain/index.ts";

/** -1234,5 | -1.234,5 | -1234.5, with an optional % or € after it; a dot before three digits groups. */
const NUMBER = /^\s*(-?)([1-9]\d{0,2}(?:\.\d{3})+|\d+)(?:,(\d+)|\.(\d+))?\s*(?:%|€)?\s*$/;

const FORMS: Readonly<Record<Exclude<ColumnNumberFormat, "">, [decimals: number, unit: string]>> = {
  integer: [0, ""],
  decimal1: [1, ""],
  decimal2: [2, ""],
  percent0: [0, " %"],
  percent1: [1, " %"],
  eur: [2, " €"],
};

/** `text` in `format`; a percentage is the number as typed, never a hundred times it. */
export function formatNumber(text: string, format: ColumnNumberFormat): string {
  const found = NUMBER.exec(text);
  if (format === "" || !found) return text;
  const [, sign, whole, comma, point] = found;
  const [decimals, unit] = FORMS[format];
  const fraction = comma ?? point ?? "";
  // Whole digits, so that half is rounded away from zero exactly.
  const digits = whole!.replaceAll(".", "") + fraction.slice(0, decimals).padEnd(decimals, "0");
  const rounded = String(BigInt(digits) + ((fraction[decimals] ?? "0") >= "5" ? 1n : 0n));
  const padded = rounded.padStart(decimals + 1, "0");
  const units = padded.slice(0, padded.length - decimals).replace(/\B(?=(\d{3})+$)/g, ".");
  const minus = sign && /[1-9]/.test(rounded) ? "-" : "";
  return minus + units + (decimals ? "," + padded.slice(-decimals) : "") + unit;
}

/** The rows as they are shown: the heading row stays as typed. */
export const formattedRows = (
  rows: readonly (readonly string[])[],
  formats: readonly ColumnNumberFormat[],
  header: boolean,
): string[][] =>
  rows.map((row, r) =>
    header && r === 0 ? [...row] : row.map((text, c) => formatNumber(text, formats[c] ?? "")),
  );
