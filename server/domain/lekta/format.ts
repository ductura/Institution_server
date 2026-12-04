// SRV-LEKTA-VEZA: what student.assignment-format-rules.get takes from the
// Lekta package of the institution's profile. Pure: no I/O.
//
// font, size, spacing and the citation style come only from a verified rule
// (status potvrdeno): an unverified value is never presented as the faculty's
// requirement. Every rule of the package, verified or not, is in `rules` with
// its status, so the editor can show the faculty's requirements and mark the
// unverified ones. A rule whose value has a shape the contract does not carry
// is left out of the list rather than sent in part.
import type { LektaPackage, LektaRule } from "./package.ts";

/** The bounds of the list; the contract (server/contracts/routes/format-rules.ts) has the same. */
export const FACULTY_RULES_MAX = 200;
export const FACULTY_RULE_ID_MAX = 120;
export const FACULTY_RULE_LABEL_MAX = 200;
export const FACULTY_RULE_CATEGORY_MAX = 40;
export const FACULTY_RULE_TEXT_MAX = 500;
export const FACULTY_RULE_LIST_MAX = 50;
export const FACULTY_RULE_FIELDS_MAX = 20;
export const FACULTY_FONT_MAX = 80;
export const FACULTY_CITATION_STYLE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const FACULTY_CITATION_STYLE_MAX = 40;

type Scalar = string | number;
export type FacultyRuleValue = Scalar | boolean | Scalar[] | Record<string, Scalar>;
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
  rules: FacultyRule[];
};

const isText = (v: unknown, max: number): v is string =>
  typeof v === "string" && v.trim() !== "" && v.length <= max;
const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isScalar = (v: unknown): v is Scalar => isText(v, FACULTY_RULE_TEXT_MAX) || isNumber(v);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** The value in a shape the contract carries, or undefined. */
function valueOf(raw: unknown): FacultyRuleValue | undefined {
  if (isScalar(raw) || typeof raw === "boolean") return raw;
  if (Array.isArray(raw)) {
    if (raw.length === 0 || raw.length > FACULTY_RULE_LIST_MAX || !raw.every(isScalar)) return;
    return [...raw];
  }
  if (isRecord(raw)) {
    const entries = Object.entries(raw);
    if (entries.length === 0 || entries.length > FACULTY_RULE_FIELDS_MAX) return;
    if (!entries.every(([key, v]) => isText(key, FACULTY_RULE_CATEGORY_MAX) && isScalar(v))) return;
    return Object.fromEntries(entries) as Record<string, Scalar>;
  }
  return undefined;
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
function verified(pkg: LektaPackage, checkId: string): unknown {
  return pkg.pravila.find((rule) => rule.checkId === checkId && rule.status === "potvrdeno")
    ?.vrijednost;
}

/** The first entry of a list, or the value itself: Lekta lists the allowed values, first preferred. */
const first = (v: unknown): unknown => (Array.isArray(v) ? v[0] : v);

function inRange(v: unknown, min: number, max: number): number | null {
  return isNumber(v) && v >= min && v <= max ? v : null;
}

export function facultyFormatOf(profileId: string, pkg: LektaPackage): FacultyFormat {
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
    rules: pkg.pravila
      .map(ruleOf)
      .filter((rule): rule is FacultyRule => rule !== null)
      .slice(0, FACULTY_RULES_MAX),
  };
}
