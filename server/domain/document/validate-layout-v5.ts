/**
 * The `layout` of a text block of document v5 (docs/contracts/
 * document-schema-v5.md §2.18): spacing, first line, border, shading and page
 * flow. A closed set of keys, at least one of them; nothing is repaired and
 * nothing is filled in, and a valid layout is copied with sorted keys.
 */

import { isPlainObject } from "../json/index.ts";
import {
  BORDER_SIDES,
  BORDER_STYLES,
  BORDER_WIDTH_BOUNDS,
  LAYOUT_BOUNDS,
  LAYOUT_FLAGS,
  MAX_TAB_STOPS,
  TAB_STOP_ALIGNMENTS,
  TAB_STOP_LEADERS,
  TAB_STOP_POSITION_BOUNDS,
  isDocumentColor,
  isIntegerWithin,
  type BlockLayout,
} from "./schema.ts";
import { checkUnknownFields } from "./validate-sources.ts";
import type { ValidationError } from "./validate.ts";

type Raw = Record<string, unknown>;

const LAYOUT_FIELDS: ReadonlySet<string> = new Set([
  ...Object.keys(LAYOUT_BOUNDS),
  ...LAYOUT_FLAGS,
  "border",
  "shading",
  "tabStops",
]);
const BORDER_FIELDS: ReadonlySet<string> = new Set(["color", "sides", "style", "width"]);
const TAB_STOP_FIELDS: ReadonlySet<string> = new Set(["align", "leader", "position"]);

/** `undefined` when invalid; every error is reported at its own key. */
export function validateLayout(
  raw: unknown,
  path: string,
  errors: ValidationError[],
): BlockLayout | undefined {
  if (!isPlainObject(raw) || Object.keys(raw).length === 0) {
    errors.push({ path, code: "LAYOUT_INVALID" });
    return undefined;
  }
  const before = errors.length;
  checkUnknownFields(raw, LAYOUT_FIELDS, path, errors);
  const layout: Raw = {};
  for (const key of [...LAYOUT_FIELDS].sort()) {
    if (!Object.hasOwn(raw, key)) continue;
    if (key === "border") {
      layout.border = validateBorder(raw.border, `${path}.border`, errors);
    } else if (key === "tabStops") {
      layout.tabStops = validateTabStops(raw.tabStops, `${path}.tabStops`, errors);
    } else if (isLayoutValue(key, raw[key])) {
      layout[key] = raw[key];
    } else {
      errors.push({ path: `${path}.${key}`, code: "LAYOUT_VALUE_INVALID" });
    }
  }
  return errors.length > before ? undefined : (layout as BlockLayout);
}

function isLayoutValue(key: string, value: unknown): boolean {
  if (key === "shading") return isDocumentColor(value);
  if (key in LAYOUT_BOUNDS) {
    return isIntegerWithin(value, LAYOUT_BOUNDS[key as keyof typeof LAYOUT_BOUNDS]);
  }
  return typeof value === "boolean";
}

function validateBorder(raw: unknown, path: string, errors: ValidationError[]): Raw | undefined {
  if (!isPlainObject(raw)) {
    errors.push({ path, code: "LAYOUT_BORDER_INVALID" });
    return undefined;
  }
  checkUnknownFields(raw, BORDER_FIELDS, path, errors);
  const refuse = (key: string) =>
    errors.push({ path: `${path}.${key}`, code: "LAYOUT_BORDER_INVALID" });
  const sides = borderSides(raw.sides);
  if (sides === null) refuse("sides");
  if (!(BORDER_STYLES as readonly unknown[]).includes(raw.style)) refuse("style");
  if (!isIntegerWithin(raw.width, BORDER_WIDTH_BOUNDS)) refuse("width");
  const hasColor = Object.hasOwn(raw, "color");
  if (hasColor && !isDocumentColor(raw.color)) refuse("color");
  return { ...(hasColor ? { color: raw.color } : {}), sides, style: raw.style, width: raw.width };
}

/** At least one stop and at most `MAX_TAB_STOPS`, each further right than the one before. */
function validateTabStops(
  raw: unknown,
  path: string,
  errors: ValidationError[],
): Raw[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_TAB_STOPS) {
    errors.push({ path, code: "LAYOUT_TAB_STOPS_INVALID" });
    return undefined;
  }
  let last = 0;
  return Array.from(raw as unknown[]).map((stop, index) => {
    const stopPath = `${path}[${index}]`;
    if (!isPlainObject(stop)) {
      errors.push({ path: stopPath, code: "LAYOUT_TAB_STOPS_INVALID" });
      return {};
    }
    checkUnknownFields(stop, TAB_STOP_FIELDS, stopPath, errors);
    const { align, leader, position } = stop;
    const refuse = (key: string) =>
      errors.push({ path: `${stopPath}.${key}`, code: "LAYOUT_TAB_STOPS_INVALID" });
    if (!(TAB_STOP_ALIGNMENTS as readonly unknown[]).includes(align)) refuse("align");
    const hasLeader = Object.hasOwn(stop, "leader");
    if (hasLeader && !(TAB_STOP_LEADERS as readonly unknown[]).includes(leader)) refuse("leader");
    if (isIntegerWithin(position, TAB_STOP_POSITION_BOUNDS) && (position as number) > last) {
      last = position as number;
    } else refuse("position");
    return { align, ...(hasLeader ? { leader } : {}), position };
  });
}

/** The sides as a fresh array: at least one, each once, in the order of `BORDER_SIDES`. */
function borderSides(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const sides = Array.from(raw as unknown[]);
  const expected = BORDER_SIDES.filter((side) => sides.includes(side));
  return sides.length === expected.length && sides.every((side, i) => side === expected[i])
    ? expected
    : null;
}
