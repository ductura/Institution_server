// SRV-LEKTA-VEZA: what student.assignment-format-rules.get takes from the
// Lekta package of the institution's profile. Pure: no I/O.
//
// font, size, spacing and the citation style come only from a verified rule
// (status potvrdeno): an unverified value is never presented as the faculty's
// requirement. Every rule of the package, verified or not, is in `rules` with
// its status, so the editor can show the faculty's requirements and mark the
// unverified ones. The value is the package's JSON as it is (a list of
// sections with their terms, heading rules by level, null where the source
// states no value); a value that nests deeper or is larger than the bounds
// below is left out of the list rather than sent in part.
import { tableLinesOf, type TableLines } from "./table-lines.ts";
import { tableWholeOf, type TableWhole } from "./table-whole.ts";
import type { LektaRules } from "./history.ts";
import type { LektaRule } from "./package.ts";

/** The bounds of the list; the contract (server/contracts/routes/format-rules.ts) has the same. */
export const FACULTY_RULES_MAX = 200;
export const FACULTY_RULE_ID_MAX = 120;
export const FACULTY_RULE_LABEL_MAX = 200;
export const FACULTY_RULE_CATEGORY_MAX = 40;
export const FACULTY_RULE_TEXT_MAX = 500;
export const FACULTY_RULE_LIST_MAX = 50;
export const FACULTY_RULE_FIELDS_MAX = 30;
/** How deep a value nests (a list of sections with their terms is 3). */
export const FACULTY_RULE_DEPTH_MAX = 5;
/** The longest value as JSON text. */
export const FACULTY_RULE_VALUE_MAX = 8000;
export const FACULTY_FONT_MAX = 80;
export const FACULTY_CITATION_STYLE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const FACULTY_CITATION_STYLE_MAX = 40;

/** JSON: a text, number, flag, null (the source states no value), list or object of them. */
export type FacultyRuleValue =
  null | string | number | boolean | FacultyRuleValue[] | { [key: string]: FacultyRuleValue };
export type FacultyRuleStatus = "verified" | "unverified";
export type FacultyRule = {
  ruleId: string;
  label: string;
  category: string;
  value: FacultyRuleValue;
  status: FacultyRuleStatus;
};
export type FacultyFormat = {
  profileId: string;
  packageVersion: string;
  font: string | null;
  size: number | null;
  spacing: number | null;
  citationStyle: string | null;
  /** Ids of the faculty's title-page template and declaration (SRV-LEKTA-OSVJEZI); null: none. */
  titlePageTemplateId: string | null;
  declarationId: string | null;
  tableLines: TableLines;
  /** Whether a table that fits a page stays whole on it; null: the instructions do not say. */
  tableWhole: TableWhole | null;
  rules: FacultyRule[];
};

const isText = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.trim() !== "" && v.length <= max;
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** True for JSON within the bounds; the depth counts lists and objects. */
function isValue(v: unknown, depth: number): v is FacultyRuleValue {
  if (typeof v === "string") return v.length <= FACULTY_RULE_TEXT_MAX;
  if (v === null || isNumber(v) || typeof v === "boolean") return true;
  if (depth >= FACULTY_RULE_DEPTH_MAX) return false;
  if (Array.isArray(v))
    return v.length <= FACULTY_RULE_LIST_MAX && v.every((item) => isValue(item, depth + 1));
  if (!isRecord(v) || Object.getPrototypeOf(v) !== Object.prototype) return false;
  const entries = Object.entries(v);
  return (
    entries.length <= FACULTY_RULE_FIELDS_MAX &&
    entries.every(
      ([key, item]) => isText(key, FACULTY_RULE_CATEGORY_MAX) && isValue(item, depth + 1),
    )
  );
}

/** The value as the contract carries it, or undefined (too deep, too large, not JSON). */
function valueOf(raw: unknown): FacultyRuleValue | undefined {
  if (!isValue(raw, 0)) return undefined;
  if (JSON.stringify(raw).length > FACULTY_RULE_VALUE_MAX) return undefined;
  return structuredClone(raw);
}

function ruleOf(rule: LektaRule): FacultyRule | null {
  const ruleId = rule.ruleId ?? rule.id;
  const label = rule.label ?? rule.opis;
  const category = rule.category ?? rule.podrucje;
  const value = valueOf(rule.vrijednost);
  if (
    value === undefined ||
    !isText(ruleId, FACULTY_RULE_ID_MAX) ||
    !isText(label, FACULTY_RULE_LABEL_MAX) ||
    !isText(category, FACULTY_RULE_CATEGORY_MAX)
  )
    return null;
  return {
    ruleId,
    label,
    category,
    value,
    status: rule.status === "potvrdeno" ? "verified" : "unverified",
  };
}

/** The value of the verified rule with this check id; an unverified one does not count. */
function verified(pkg: LektaRules, checkId: string): unknown {
  return pkg.pravila.find((rule) => rule.checkId === checkId && rule.status === "potvrdeno")
    ?.vrijednost;
}

/** The first entry of a list, or the value itself: Lekta lists the allowed values, first preferred. */
const first = (v: unknown): unknown => (Array.isArray(v) ? v[0] : v);

function inRange(v: unknown, min: number, max: number): number | null {
  return isNumber(v) && v >= min && v <= max ? v : null;
}

export function facultyFormatOf(profileId: string, pkg: LektaRules): FacultyFormat {
  const font = first(verified(pkg, "font"));
  const style = verified(pkg, "citation-style");
  return {
    profileId,
    packageVersion: pkg.packageVersion,
    font: isText(font, FACULTY_FONT_MAX) ? font : null,
    size: inRange(first(verified(pkg, "font-size")), 6, 72),
    spacing: inRange(first(verified(pkg, "line-spacing")), 1, 3),
    citationStyle:
      isText(style, FACULTY_CITATION_STYLE_MAX) && FACULTY_CITATION_STYLE.test(style)
        ? style
        : null,
    titlePageTemplateId: pkg.naslovnicaId ?? null,
    declarationId: pkg.izjavaId ?? null,
    tableLines: tableLinesOf(profileId),
    tableWhole: tableWholeOf(profileId),
    rules: pkg.pravila
      .map(ruleOf)
      .filter((rule): rule is FacultyRule => rule !== null)
      .slice(0, FACULTY_RULES_MAX),
  };
}
