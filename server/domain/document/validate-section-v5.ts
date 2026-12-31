/**
 * The `section` of a heading of document v5 (docs/contracts/
 * document-schema-v5.md §2.22): headers and footers, page numbers, orientation
 * and gutter. A closed set of keys, at least one of them; nothing is repaired
 * and nothing is filled in, and a valid section is copied with sorted keys.
 */

import { isPlainObject } from "../json/index.ts";
import { isAllowedText } from "./forbidden.ts";
import {
  GUTTER_BOUNDS,
  MAX_RUNNING_PARTS,
  MAX_RUNNING_TEXT_CODE_POINTS,
  PAGE_NUMBER_FORMATS,
  PAGE_NUMBER_START_BOUNDS,
  PAGE_ORIENTATIONS,
  RUNNING_FIELDS,
  RUNNING_PAGES,
  RUNNING_SLOTS,
  isIntegerWithin,
  type DocumentSection,
  type RunningPart,
} from "./schema.ts";
import { checkUnknownFields } from "./validate-sources.ts";
import type { ValidationError } from "./validate.ts";

type Raw = Record<string, unknown>;

const SECTION_FIELDS: ReadonlySet<string> = new Set([
  "footers",
  "gutter",
  "headers",
  "orientation",
  "pageNumbering",
]);
const NUMBERING_FIELDS: ReadonlySet<string> = new Set(["format", "start"]);
const PAGE_FIELDS: ReadonlySet<string> = new Set(RUNNING_PAGES);
const SLOT_FIELDS: ReadonlySet<string> = new Set(RUNNING_SLOTS);
const TEXT_PART_FIELDS: ReadonlySet<string> = new Set(["text", "type"]);
const FIELD_PART_FIELDS: ReadonlySet<string> = new Set(["type"]);

/** `undefined` when invalid; every error is reported at its own key. */
export function validateSection(
  raw: unknown,
  path: string,
  errors: ValidationError[],
): DocumentSection | undefined {
  if (!isPlainObject(raw) || Object.keys(raw).length === 0) {
    errors.push({ path, code: "SECTION_INVALID" });
    return undefined;
  }
  const before = errors.length;
  checkUnknownFields(raw, SECTION_FIELDS, path, errors);
  const section: Raw = {};
  for (const key of SECTION_FIELDS) {
    if (!Object.hasOwn(raw, key)) continue;
    const value = raw[key];
    const at = `${path}.${key}`;
    if (key === "headers" || key === "footers") {
      section[key] = closedObject(value, PAGE_FIELDS, at, errors, (line, page) =>
        closedObject(line, SLOT_FIELDS, page, errors, (parts, slot) =>
          runningParts(parts, slot, errors),
        ),
      );
    } else if (key === "pageNumbering") {
      section[key] = pageNumbering(value, at, errors);
    } else {
      const ok =
        key === "gutter"
          ? isIntegerWithin(value, GUTTER_BOUNDS)
          : isOneOf(PAGE_ORIENTATIONS, value);
      if (!ok) errors.push({ path: at, code: "SECTION_VALUE_INVALID" });
      section[key] = value;
    }
  }
  return errors.length > before ? undefined : (section as DocumentSection);
}

const isOneOf = (list: readonly unknown[], value: unknown): boolean => list.includes(value);

/** An object of the given keys, each optional; an empty one is an empty header, footer or page. */
function closedObject(
  raw: unknown,
  fields: ReadonlySet<string>,
  path: string,
  errors: ValidationError[],
  read: (value: unknown, path: string) => unknown,
): Raw | undefined {
  if (!isPlainObject(raw)) {
    errors.push({ path, code: "SECTION_RUNNING_INVALID" });
    return undefined;
  }
  checkUnknownFields(raw, fields, path, errors);
  const out: Raw = {};
  for (const key of [...fields].sort()) {
    if (Object.hasOwn(raw, key)) out[key] = read(raw[key], `${path}.${key}`);
  }
  return out;
}

/** What stands at one place of a header or footer, in reading order; an empty place is left out. */
function runningParts(raw: unknown, path: string, errors: ValidationError[]): RunningPart[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_RUNNING_PARTS) {
    errors.push({ path, code: "SECTION_RUNNING_INVALID" });
    return [];
  }
  return Array.from(raw as unknown[], (part, i): RunningPart => {
    const at = `${path}[${i}]`;
    const isText = isPlainObject(part) && part.type === "text";
    if (!isPlainObject(part) || !(isText || isOneOf(RUNNING_FIELDS, part.type))) {
      errors.push({ path: at, code: "SECTION_RUNNING_INVALID" });
      return { type: "chapter" };
    }
    checkUnknownFields(part, isText ? TEXT_PART_FIELDS : FIELD_PART_FIELDS, at, errors);
    if (!isText) return { type: part.type as (typeof RUNNING_FIELDS)[number] };
    if (!isRunningText(part.text)) {
      errors.push({ path: `${at}.text`, code: "SECTION_RUNNING_INVALID" });
    }
    return { text: part.text as string, type: "text" };
  });
}

/** Text of one line (other line breaks are forbidden anyway); spaces at its ends stay, as in "Stranica " before a number. */
const isRunningText = (value: unknown): boolean =>
  isAllowedText(value, MAX_RUNNING_TEXT_CODE_POINTS) && !/[\u2028\u2029]/u.test(value);

function pageNumbering(raw: unknown, path: string, errors: ValidationError[]): Raw | undefined {
  if (!isPlainObject(raw)) {
    errors.push({ path, code: "SECTION_VALUE_INVALID" });
    return undefined;
  }
  checkUnknownFields(raw, NUMBERING_FIELDS, path, errors);
  const refuse = (key: string) =>
    errors.push({ path: `${path}.${key}`, code: "SECTION_VALUE_INVALID" });
  if (!isOneOf(PAGE_NUMBER_FORMATS, raw.format)) refuse("format");
  const hasStart = Object.hasOwn(raw, "start");
  if (hasStart && !isIntegerWithin(raw.start, PAGE_NUMBER_START_BOUNDS)) refuse("start");
  return { format: raw.format, ...(hasStart ? { start: raw.start } : {}) };
}
