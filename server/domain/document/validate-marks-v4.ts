/**
 * The marks of document v4 (docs/contracts/document-schema-v4.md §3) and v5
 * (document-schema-v5.md §3): a mark without attributes is a string, one with
 * attributes an object with a closed set of keys. Each type appears once, in
 * the canonical order of the version, and `sup` never with `sub`. v5 adds
 * `strike`, `smallCaps`, `underlineStyle` (never with `underline`),
 * `textColor` and `letterSpacing`, which v4 refuses with MARK_INVALID. Nothing is repaired; a valid
 * mark is copied with sorted keys.
 */

import { isAllowedText } from "./forbidden.ts";
import { isPlainObject } from "../json/index.ts";
import {
  DOCUMENT_SCHEMA_VERSION_V4,
  DOCUMENT_SCHEMA_VERSION_V5,
  LETTER_SPACING_BOUNDS,
  MARK_V4_ORDER,
  MARK_V5_ORDER,
  MAX_INDEX_TERM_CODE_POINTS,
  MAX_LINK_HREF_LENGTH,
  UNDERLINE_STYLES,
  isDocumentColor,
  isIntegerWithin,
  isSourceId,
  markV5Type,
  type MarkV5,
  type RichSchemaVersion,
} from "./schema.ts";
import { checkUnknownFields } from "./validate-sources.ts";
import type { ValidationError } from "./validate.ts";

type Raw = Record<string, unknown>;

const STRING_MARKS_V4 = ["bold", "italic", "underline", "sup", "sub", "imported"];
/** The marks without attributes of each version. */
const STRING_MARKS: ReadonlyMap<RichSchemaVersion, ReadonlySet<string>> = new Map([
  [DOCUMENT_SCHEMA_VERSION_V4, new Set(STRING_MARKS_V4)],
  [DOCUMENT_SCHEMA_VERSION_V5, new Set([...STRING_MARKS_V4, "strike", "smallCaps"])],
]);
const MARK_ORDER: ReadonlyMap<RichSchemaVersion, readonly string[]> = new Map<
  RichSchemaVersion,
  readonly string[]
>([
  [DOCUMENT_SCHEMA_VERSION_V4, MARK_V4_ORDER],
  [DOCUMENT_SCHEMA_VERSION_V5, MARK_V5_ORDER],
]);
const COLOR = /^#[0-9a-f]{6}$/;
const LANG = /^[a-z]{2,3}$/;
const HREF = /^(?:https?:\/\/|mailto:)[\x21-\x7e]+$/;

type Rule = (value: unknown) => boolean;

/**
 * One line of an index entry: not blank, at most 200 code points, no FORBIDDEN
 * code point (controls are among them) and none that breaks a line or that XML
 * cannot carry.
 */
function isIndexText(value: unknown): boolean {
  return (
    isAllowedText(value, MAX_INDEX_TERM_CODE_POINTS) &&
    value.trim() !== "" &&
    !/[\p{Zl}\p{Zp}\uFFFE\uFFFF]/u.test(value)
  );
}
/** Whether a link mark may lead there (§3): a web or a mail address, nothing else. */
export const isLinkHref = (value: unknown): value is string =>
  typeof value === "string" && value.length <= MAX_LINK_HREF_LENGTH && HREF.test(value);

/** The attributes of a mark, each with its rule. */
type MarkRule = { required: Record<string, Rule>; optional: Record<string, Rule> };
/** Each mark with attributes: its required and optional attributes (§3). */
const OBJECT_MARKS_V4: readonly (readonly [string, MarkRule])[] = [
  [
    "highlight",
    {
      required: { color: (value) => typeof value === "string" && COLOR.test(value) },
      optional: {},
    },
  ],
  [
    "lang",
    { required: { lang: (value) => typeof value === "string" && LANG.test(value) }, optional: {} },
  ],
  [
    "link",
    {
      required: {
        href: isLinkHref,
      },
      optional: {},
    },
  ],
  ["paste", { required: { pasteId: isSourceId }, optional: { sourceId: isSourceId } }],
];
const OBJECT_MARKS: ReadonlyMap<RichSchemaVersion, ReadonlyMap<string, MarkRule>> = new Map([
  [DOCUMENT_SCHEMA_VERSION_V4, new Map(OBJECT_MARKS_V4)],
  [
    DOCUMENT_SCHEMA_VERSION_V5,
    new Map([
      ...OBJECT_MARKS_V4,
      [
        "underlineStyle",
        {
          required: { style: (value) => (UNDERLINE_STYLES as readonly unknown[]).includes(value) },
          optional: { color: isDocumentColor },
        },
      ],
      ["textColor", { required: { color: isDocumentColor }, optional: {} }],
      [
        "indexTerm",
        {
          required: {},
          optional: { term: isIndexText, sub: isIndexText, see: isIndexText, seeAlso: isIndexText },
        },
      ],
      [
        "letterSpacing",
        {
          required: {
            twips: (value) => value !== 0 && isIntegerWithin(value, LETTER_SPACING_BOUNDS),
          },
          optional: {},
        },
      ],
    ]),
  ],
]);

/**
 * §3: each type once, in the order of `version` (`MARK_V4_ORDER`,
 * `MARK_V5_ORDER`), never `sup` with `sub` and never `underline` with
 * `underlineStyle`. The version is the reader's.
 */
export function validateMarksV4(
  rawMarks: unknown[],
  path: string,
  errors: ValidationError[],
  version: RichSchemaVersion = DOCUMENT_SCHEMA_VERSION_V4,
): MarkV5[] | null {
  const marks: MarkV5[] = [];
  let ok = true;
  Array.from(rawMarks).forEach((raw, index) => {
    const markPath = `${path}[${index}]`;
    const mark = validateMark(raw, markPath, version, errors);
    if (!mark) {
      ok = false;
      return;
    }
    if (marks.some((seen) => markV5Type(seen) === markV5Type(mark))) {
      errors.push({ path: markPath, code: "MARKS_DUPLICATE" });
      ok = false;
      return;
    }
    marks.push(mark);
  });
  if (!ok) return null;
  const order = MARK_ORDER.get(version)!;
  const ranks = marks.map((mark) => order.indexOf(markV5Type(mark)));
  if (ranks.some((rank, i) => i > 0 && rank < ranks[i - 1]!)) {
    errors.push({ path, code: "MARKS_UNSORTED" });
    return null;
  }
  if (
    (marks.includes("sup") && marks.includes("sub")) ||
    (marks.includes("underline") && marks.some((mark) => markV5Type(mark) === "underlineStyle"))
  ) {
    errors.push({ path, code: "MARKS_EXCLUSIVE" });
    return null;
  }
  return marks;
}

function validateMark(
  raw: unknown,
  path: string,
  version: RichSchemaVersion,
  errors: ValidationError[],
): MarkV5 | null {
  if (typeof raw === "string") {
    if (STRING_MARKS.get(version)!.has(raw)) return raw as MarkV5;
    errors.push({ path, code: "MARK_INVALID" });
    return null;
  }
  const rule =
    isPlainObject(raw) && typeof raw.type === "string"
      ? OBJECT_MARKS.get(version)!.get(raw.type)
      : undefined;
  if (!isPlainObject(raw) || rule === undefined) {
    errors.push({ path, code: "MARK_INVALID" });
    return null;
  }
  const rules = { ...rule.required, ...rule.optional };
  const allowed = ["type", ...Object.keys(rules)];
  checkUnknownFields(raw, new Set(allowed), path, errors);
  let ok = Object.keys(raw).every((key) => allowed.includes(key));
  // Keys in sorted order, so equal marks serialise equally (marksKey, JCS).
  const mark: Raw = {};
  for (const key of [...allowed].sort()) {
    if (key === "type") {
      mark.type = raw.type;
    } else if (Object.hasOwn(raw, key) || Object.hasOwn(rule.required, key)) {
      if (!rules[key]!(raw[key])) {
        errors.push({ path: `${path}.${key}`, code: "MARK_ATTRIBUTE_INVALID" });
        ok = false;
      }
      mark[key] = raw[key];
    }
  }
  // A single line without a colour is written one way only, as `underline`.
  if (ok && mark.type === "underlineStyle" && mark.style === "single" && !("color" in mark)) {
    errors.push({ path: `${path}.style`, code: "MARK_ATTRIBUTE_INVALID" });
    ok = false;
  }
  return ok ? (mark as MarkV5) : null;
}

/** Equal for two mark arrays exactly when the marks and their attributes are equal. */
export function marksV4Key(marks: readonly MarkV5[]): string {
  return JSON.stringify(marks);
}
