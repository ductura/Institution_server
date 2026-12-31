/**
 * The `paragraphStyles` of document v5 (docs/contracts/document-schema-v5.md
 * §2.24): the named styles a student adds to a work, each an id, a name and
 * the formatting it gives. The styles of the faculty are not here, they come
 * from its rules profile, and neither is a font or a size, which are not the
 * student's to choose. Nothing is repaired.
 */

import { isPlainObject } from "../json/index.ts";
import { isAllowedTrimmedText } from "./forbidden.ts";
import {
  MAX_PARAGRAPH_STYLES,
  MAX_PARAGRAPH_STYLE_NAME_CODE_POINTS,
  PARAGRAPH_STYLE_MARKS,
  isParagraphAlignment,
  isParagraphIndent,
  isSourceId,
  markV5Type,
  type MarkV5,
  type ParagraphStyle,
} from "./schema.ts";
import { validateLayout } from "./validate-layout-v5.ts";
import { validateMarksV4 } from "./validate-marks-v4.ts";
import { checkUnknownFields } from "./validate-sources.ts";
import type { ValidationError } from "./validate.ts";

const STYLE_FIELDS: ReadonlySet<string> = new Set([
  "id",
  "name",
  "align",
  "indent",
  "layout",
  "marks",
]);
/** The characters Word keeps out of the name of a style: a comma there begins a second name. */
const REFUSED_IN_NAME = /[\\;,{}\p{Zl}\p{Zp}]/u;

/** Two names that a list of styles would show as one. */
const nameKey = (name: string): string => name.normalize("NFC").toLowerCase();

const isStyleName = (value: unknown): value is string =>
  isAllowedTrimmedText(value, MAX_PARAGRAPH_STYLE_NAME_CODE_POINTS) && !REFUSED_IN_NAME.test(value);

/** The marks a style gives its whole paragraph: at least one, only of the closed list. */
function styleMarks(raw: unknown, path: string, errors: ValidationError[]): MarkV5[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) {
    errors.push({ path, code: "PARAGRAPH_STYLE_MARKS_INVALID" });
    return undefined;
  }
  const marks = validateMarksV4(raw, path, errors, 5);
  if (marks === null) return undefined;
  const refused = marks.findIndex(
    (mark) => !(PARAGRAPH_STYLE_MARKS as readonly string[]).includes(markV5Type(mark)),
  );
  if (refused !== -1) {
    errors.push({ path: `${path}[${refused}]`, code: "PARAGRAPH_STYLE_MARKS_INVALID" });
    return undefined;
  }
  return marks;
}

/** The styles as a fresh copy with sorted keys, or null when any of them is refused. */
export function validateParagraphStyles(
  value: unknown,
  errors: ValidationError[],
): ParagraphStyle[] | null {
  const path = "$.paragraphStyles";
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_PARAGRAPH_STYLES) {
    errors.push({ path, code: "PARAGRAPH_STYLES_INVALID" });
    return null;
  }
  const before = errors.length;
  const ids = new Set<unknown>();
  const names = new Set<string>();
  const styles: ParagraphStyle[] = [];
  Array.from(value as unknown[]).forEach((item, index) => {
    const at = `${path}[${index}]`;
    if (!isPlainObject(item)) {
      errors.push({ path: at, code: "PARAGRAPH_STYLES_INVALID" });
      return;
    }
    checkUnknownFields(item, STYLE_FIELDS, at, errors);
    const { id, name } = item;
    const has = (key: string) => Object.hasOwn(item, key);
    if (!isSourceId(id) || ids.has(id)) {
      errors.push({ path: `${at}.id`, code: "PARAGRAPH_STYLE_ID_INVALID" });
    }
    ids.add(id);
    if (!isStyleName(name) || names.has(nameKey(name))) {
      errors.push({ path: `${at}.name`, code: "PARAGRAPH_STYLE_NAME_INVALID" });
    } else {
      names.add(nameKey(name));
    }
    if (has("align") && !isParagraphAlignment(item.align)) {
      errors.push({ path: `${at}.align`, code: "PARAGRAPH_ALIGN_INVALID" });
    }
    if (has("indent") && !isParagraphIndent(item.indent)) {
      errors.push({ path: `${at}.indent`, code: "PARAGRAPH_INDENT_INVALID" });
    }
    const layout = has("layout") ? validateLayout(item.layout, `${at}.layout`, errors) : undefined;
    const marks = has("marks") ? styleMarks(item.marks, `${at}.marks`, errors) : undefined;
    styles.push({
      ...(has("align") ? { align: item.align } : {}),
      id,
      ...(has("indent") ? { indent: item.indent } : {}),
      ...(layout === undefined ? {} : { layout }),
      ...(marks === undefined ? {} : { marks }),
      name,
    } as ParagraphStyle);
  });
  return errors.length > before ? null : styles;
}
