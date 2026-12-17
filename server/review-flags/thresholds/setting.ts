/**
 * The institution's thresholds of the two review flags that have no threshold
 * in the database (IDE-F3-SRV-ZASTAVICE-PRAGOVI): fast writing and few
 * revisions. There are no defaults: an institution that has set nothing has
 * threshold_not_set on both. The threshold of pasted text is the faculty's
 * threshold of the kind pasted_unknown (work.origin-thresholds), not this file.
 *
 * `config/faculties/<faculty>/review-flags.json` is exactly
 * `{format: "ductura-faculty-review-flags-v1", fastWritingInputsPerMinute,
 * fewRevisionsChanges}`, each a whole number (1 to 60 000 and 1 to 100 000) or
 * null. Anything else (a missing file, a typo, an extra key, another format, a
 * value out of range) sets neither. The file changes only through the owner's
 * PR (OC-1). This module reads one file under a root it is given; it reads no
 * environment and opens no network.
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const REVIEW_FLAGS_SETTING_FORMAT = "ductura-faculty-review-flags-v1";
export const REVIEW_FLAGS_SETTING_FILE = "review-flags.json";
export const REVIEW_FLAGS_SETTING_MAX_BYTES = 1024;
export const FAST_WRITING_MAX = 60_000;
export const FEW_REVISIONS_MAX = 100_000;
const FACULTY_SLUG = /^[a-z0-9-]{2,32}$/u;
const KEYS = ["fastWritingInputsPerMinute", "fewRevisionsChanges", "format"];

export type ReviewFlagsSetting = {
  readonly fastWritingInputsPerMinute: number | null;
  readonly fewRevisionsChanges: number | null;
};

/** Neither threshold set: the default for every institution. */
export const REVIEW_FLAGS_SETTING_NONE: ReviewFlagsSetting = Object.freeze({
  fastWritingInputsPerMinute: null,
  fewRevisionsChanges: null,
});

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

const isLimit = (value: unknown, max: number): value is number | null =>
  value === null ||
  (Number.isSafeInteger(value) && (value as number) >= 1 && (value as number) <= max);

/** The setting from a parsed configuration value; anything unexpected sets neither. */
export function readReviewFlagsSetting(value: unknown): ReviewFlagsSetting {
  if (!isPlainObject(value)) return REVIEW_FLAGS_SETTING_NONE;
  if (Object.getOwnPropertySymbols(value).length > 0) return REVIEW_FLAGS_SETTING_NONE;
  const keys = Object.keys(value).sort();
  if (keys.length !== KEYS.length || keys.some((key, at) => key !== KEYS[at])) {
    return REVIEW_FLAGS_SETTING_NONE;
  }
  const { format, fastWritingInputsPerMinute: fast, fewRevisionsChanges: few } = value;
  if (format !== REVIEW_FLAGS_SETTING_FORMAT) return REVIEW_FLAGS_SETTING_NONE;
  if (!isLimit(fast, FAST_WRITING_MAX) || !isLimit(few, FEW_REVISIONS_MAX)) {
    return REVIEW_FLAGS_SETTING_NONE;
  }
  return Object.freeze({ fastWritingInputsPerMinute: fast, fewRevisionsChanges: few });
}

/**
 * The setting of one faculty from `<root>/<slug>/review-flags.json`. No slug, a
 * bad slug, a missing, oversized or unreadable file, or invalid JSON sets neither.
 */
export function readReviewFlagsSettingFile(root: string, slug: string | null): ReviewFlagsSetting {
  if (slug === null || !FACULTY_SLUG.test(slug)) return REVIEW_FLAGS_SETTING_NONE;
  try {
    const path = join(root, slug, REVIEW_FLAGS_SETTING_FILE);
    const metadata = statSync(path);
    if (!metadata.isFile() || metadata.size > REVIEW_FLAGS_SETTING_MAX_BYTES) {
      return REVIEW_FLAGS_SETTING_NONE;
    }
    return readReviewFlagsSetting(JSON.parse(readFileSync(path, "utf8")) as unknown);
  } catch {
    return REVIEW_FLAGS_SETTING_NONE;
  }
}
