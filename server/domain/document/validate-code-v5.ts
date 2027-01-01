/** Document v5 §2.29: highlighted lines, origin and role of a code block. */
import { isAllowedTrimmedText } from "./forbidden.ts";
import {
  CODE_ROLES,
  MAX_CODE_FILE_NAME_CODE_POINTS,
  MAX_CODE_HIGHLIGHT_RANGES,
  MAX_CODE_ORIGIN_LINE,
  type CodeBlockNodeV5,
  type CodeLineRange,
  type CodeOrigin,
  type CodeRole,
} from "./schema.ts";
import type { ValidationError } from "./validate.ts";

type Raw = Readonly<Record<string, unknown>>;
export type CodeExtras = Pick<CodeBlockNodeV5, "highlightLines" | "origin" | "role">;

const isObject = (value: unknown): value is Raw =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const hasOnly = (value: Raw, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));
const isLine = (value: unknown, max: number): value is number =>
  Number.isInteger(value) && (value as number) >= 1 && (value as number) <= max;

/** Ascending, without overlap and inside the block, or `null`. */
function highlightsOf(value: unknown, lines: number): CodeLineRange[] | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_CODE_HIGHLIGHT_RANGES) {
    return null;
  }
  const ranges: CodeLineRange[] = [];
  let end = 0;
  for (const item of Array.from(value) as unknown[]) {
    if (!isObject(item) || !hasOnly(item, ["from", "to"])) return null;
    const { from, to } = item;
    if (!isLine(from, lines) || !isLine(to, lines) || from <= end || to < from) return null;
    ranges.push({ from, to });
    end = to;
  }
  return ranges;
}

function originOf(value: unknown): CodeOrigin | null {
  if (!isObject(value) || !hasOnly(value, ["fileName", "fromLine", "toLine"])) return null;
  const { fileName, fromLine, toLine } = value;
  if (!isLine(fromLine, MAX_CODE_ORIGIN_LINE) || !isLine(toLine, MAX_CODE_ORIGIN_LINE)) return null;
  if (toLine < fromLine) return null;
  if (!Object.hasOwn(value, "fileName")) return { fromLine, toLine };
  if (!isAllowedTrimmedText(fileName, MAX_CODE_FILE_NAME_CODE_POINTS)) return null;
  // A name, never a path: a path can carry the name of the student's account.
  return /[/\\]/.test(fileName) ? null : { fileName, fromLine, toLine };
}

/** `lines` is how many lines the text of the block has. */
export function validateCodeExtras(
  raw: Raw,
  path: string,
  lines: number,
  errors: ValidationError[],
): CodeExtras {
  const extras: CodeExtras = {};
  if (Object.hasOwn(raw, "highlightLines")) {
    const ranges = highlightsOf(raw.highlightLines, lines);
    if (ranges === null) {
      errors.push({ path: `${path}.highlightLines`, code: "CODE_HIGHLIGHT_INVALID" });
    } else extras.highlightLines = ranges;
  }
  if (Object.hasOwn(raw, "origin")) {
    const origin = originOf(raw.origin);
    if (origin === null) errors.push({ path: `${path}.origin`, code: "CODE_ORIGIN_INVALID" });
    else extras.origin = origin;
  }
  if (Object.hasOwn(raw, "role")) {
    if (!(CODE_ROLES as readonly unknown[]).includes(raw.role)) {
      errors.push({ path: `${path}.role`, code: "CODE_ROLE_INVALID" });
    } else extras.role = raw.role as CodeRole;
  }
  return extras;
}
