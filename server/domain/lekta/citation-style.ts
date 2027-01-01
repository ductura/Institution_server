// ED-FAK-02 / FAK-4-SRV: the citation style of a work, found by itself from the faculty whose rules
// the work follows; nobody confirms it by hand. What the template of the assignment or the
// institution's setting names comes first (../../database/work-export/chosen-style.ts); without either,
// the style Lekta holds: its verified specification of the faculty (paketi/citati, listed in
// citation-specs.json by scripts/lekta-katalog.ts) and the citation rule of the profile. A faculty
// with several styles is decided by the profile's own rule or by the department a specification was
// written for. Where Lekta has no style the answer names none, never FPZG.
import type { PrintedStyleId } from "../citation/index.ts";

import { lektaPackageOf } from "./catalog.ts";
import specs from "./citation-specs.json" with { type: "json" };
import type { LektaRules } from "./history.ts";

/**
 * `id`: the exact style, "hr:" and the id of Lekta's specification; null when only the family is
 * known. `family`: the nearest of the styles we print, null when no style is known. `confirmed`
 * false: no confirmed source names this style; it may be shown only as not confirmed.
 */
export type WorkCitationStyle = {
  readonly id: string | null;
  readonly family: PrintedStyleId | null;
  readonly confirmed: boolean;
};

type InText = "author-year" | "bracket-number" | "paren-number" | "note-number";
export type LektaCitationSpec = {
  readonly id: string;
  readonly faculty: string;
  readonly style: string;
  readonly outcome: string;
  readonly inText: string | null;
};
export const LEKTA_CITATION_SPECS: readonly LektaCitationSpec[] = specs;

/** The style of a specification written for some departments of the faculty only: their profiles. */
const DEPARTMENT_OF: Readonly<Record<string, string>> = {
  "ffzg-apa7": "ffzg-psihologija-",
  "ffzg-filoz-fusnote": "ffzg-filozofija-",
  pmf: "pmf-geografija-",
  "unidu-harvard": "unidu-komunikologija-",
  "unidu-povijest-fusnote": "unidu-povijest-",
  "unin-apa7": "unin-biomedicina-",
  "unin-harvard": "unin-drustveni-",
  "unin-vancouver": "unin-tehnicki-",
  "unizd-fusnote": "unizd-turizam-",
  "unizd-harvard": "unizd-turizam-",
};

/** The styles a rule may name that no faculty owns; `exact`: the family is that very style. */
const COMMON: Readonly<
  Record<string, { family: PrintedStyleId; kind: "author" | "number" | "note"; exact: boolean }>
> = {
  apa7: { family: "apa", kind: "author", exact: true },
  apa6: { family: "apa", kind: "author", exact: false },
  harvard: { family: "apa", kind: "author", exact: false },
  "chicago-author": { family: "chicago", kind: "author", exact: true },
  "chicago-notes": { family: "fusnote", kind: "note", exact: false },
  vancouver: { family: "vancouver", kind: "number", exact: true },
  ieee: { family: "ieee", kind: "number", exact: true },
  fpzg: { family: "fpzg", kind: "author", exact: true },
  "pravo-social-author": { family: "apa", kind: "author", exact: false },
  "pravo-fusnote": { family: "fusnote", kind: "note", exact: false },
};
const IN_TEXT: Readonly<Record<InText, { family: PrintedStyleId; kind: string }>> = {
  "author-year": { family: "apa", kind: "author" },
  "bracket-number": { family: "ieee", kind: "number" },
  "paren-number": { family: "vancouver", kind: "number" },
  "note-number": { family: "fusnote", kind: "note" },
};
const NONE: WorkCitationStyle = Object.freeze({ id: null, family: null, confirmed: false });

const common = (style: string) => (Object.hasOwn(COMMON, style) ? COMMON[style] : undefined);

function howItCites(spec: LektaCitationSpec): { family: PrintedStyleId; kind: string } {
  const known = common(spec.style) ?? IN_TEXT[spec.inText as InText];
  if (known === undefined) throw new Error(`Lekta citation style: ${spec.id}`);
  return known;
}

const ofSpec = (spec: LektaCitationSpec, confirmed: boolean): WorkCitationStyle => ({
  id: `hr:${spec.id}`,
  family: howItCites(spec).family,
  confirmed,
});

/** The style the profile's own rule names; a confirmed rule comes before one that is not. */
function ruleOf(rules: Pick<LektaRules, "pravila">): { style: string; confirmed: boolean } | null {
  const named = rules.pravila.filter(({ checkId }) => checkId === "citation-style");
  const confirmed = named.some(({ status }) => status === "potvrdeno");
  const values = new Set(
    named
      .filter(({ status }) => (status === "potvrdeno") === confirmed)
      .map(({ vrijednost }) => vrijednost),
  );
  const [style] = values;
  // "custom" says only that the faculty has a style of its own, which its specification describes.
  if (values.size !== 1 || typeof style !== "string" || style === "custom") return null;
  return { style, confirmed };
}

/** The style Lekta holds for the profile a work follows, in the rules it follows. */
export function lektaCitationStyleOf(
  inForce: { readonly profileId: string; readonly rules: Pick<LektaRules, "pravila"> } | null,
  facultyOf = (profileId: string) => lektaPackageOf(profileId)?.fakultet ?? null,
  all: readonly LektaCitationSpec[] = LEKTA_CITATION_SPECS,
): WorkCitationStyle {
  if (inForce === null) return NONE;
  const { profileId, rules } = inForce;
  const faculty = facultyOf(profileId);
  const ofFaculty = all.filter((spec) => spec.faculty === faculty);
  const own = ofFaculty.filter(
    ({ id }) => !Object.hasOwn(DEPARTMENT_OF, id) || profileId.startsWith(DEPARTMENT_OF[id]!),
  );
  const only = own.length === 1 ? own[0]! : null;
  const rule = ruleOf(rules);
  if (rule === null) return only === null ? NONE : ofSpec(only, true);

  // The profile's own rule is the most specific word there is; a specification adds how the style
  // it names is written, so one that cites in another way is left aside.
  const same = ofFaculty.filter(({ style }) => style === rule.style);
  const named = common(rule.style);
  const described =
    same.length > 0
      ? same
      : own.filter(
          (spec) =>
            common(spec.style) === undefined &&
            named !== undefined &&
            howItCites(spec).kind === named.kind,
        );
  if (described.length === 1) {
    const spec = described[0]!;
    return ofSpec(spec, rule.confirmed || spec === only);
  }
  if (named === undefined) return NONE;
  return { id: null, family: named.family, confirmed: rule.confirmed && named.exact };
}

/**
 * The style of a work: `chosen` by the template or the setting, otherwise the one from Lekta. A
 * chosen style this server does not know is no style, never the one of the faculty. `own`: what the
 * student chose, which holds only while no confirmed source names a style, and is never confirmed.
 */
export function workCitationStyleOf(
  chosen: PrintedStyleId | "unknown" | null,
  inForce: Parameters<typeof lektaCitationStyleOf>[0],
  own: PrintedStyleId | null,
): WorkCitationStyle {
  if (chosen === "unknown") return NONE;
  if (chosen !== null) return { id: null, family: chosen, confirmed: true };
  const known = lektaCitationStyleOf(inForce);
  return known.confirmed || own === null ? known : { id: null, family: own, confirmed: false };
}
