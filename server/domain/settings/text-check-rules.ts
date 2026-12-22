// SRV-1101 (Val 11, C-12): which text checks the editor of an institution runs
// and which Lekta profile it shows. The identifiers are the kinds of the editor
// prototype (docs/prototip/editor/review2.js KEYS and app.js S.warn, as listed
// in INVENTAR-editor.md "Provjere u tekstu"); the content of the rule package
// is Daniel's official package once it is available, not this file.
// Pure: it reads nothing and imports only the profile list beside it.
import { LEKTA_PROFILE_IDS } from "./lekta-profiles.ts";

/** The text checks of the prototype, in the order of its list. */
export const TEXT_CHECK_IDS = [
  "paste",
  "claim",
  "long",
  "colloq",
  "absolute",
  "first",
  "passive",
  "term",
  "abbr",
  "trans",
  "short",
  "hole",
  "lang",
  "numcons",
  "cite",
] as const;

export type TextCheckId = (typeof TEXT_CHECK_IDS)[number];

/**
 * LEKTA-SAVJETI-POPIS-SRV: Lekta's advice, by the editor's ids: lang
 * (grammar-hr), numcons (numeric-consistency), cite (submission-lint). On by
 * default; the only checks a faculty switches off (rules.disabledTextChecks).
 */
export const ADVICE_CHECK_IDS = [
  "lang",
  "numcons",
  "cite",
] as const satisfies readonly TextCheckId[];

/** On without an institution profile: the prototype's S.warn defaults (hole is always on). */
const BASE: ReadonlySet<TextCheckId> = new Set<TextCheckId>([
  "paste",
  "claim",
  "long",
  "term",
  "abbr",
  "hole",
  ...ADVICE_CHECK_IDS,
]);

/** Added when the institution has set a Lekta profile: the faculty then states the register. */
const WITH_PROFILE: ReadonlySet<TextCheckId> = new Set<TextCheckId>([
  "colloq",
  "absolute",
  "first",
]);

const PROFILES: ReadonlySet<string> = new Set(LEKTA_PROFILE_IDS);

/**
 * The Lekta profile an institution row holds, or null when none is set or the
 * stored value is not in the catalogue.
 */
export function lektaProfileOf(stored: unknown): string | null {
  return typeof stored === "string" && PROFILES.has(stored) ? stored : null;
}

/**
 * The enabled checks for a profile (null: none set), in TEXT_CHECK_IDS order,
 * without the advice the faculty switched off. `disabled` is stored data:
 * anything but an array of advice ids switches nothing off.
 */
export function enabledCheckIdsFor(
  profileId: string | null,
  disabled: unknown = [],
): TextCheckId[] {
  const off: ReadonlySet<unknown> = new Set(Array.isArray(disabled) ? disabled : []);
  const advice: ReadonlySet<TextCheckId> = new Set(ADVICE_CHECK_IDS);
  return TEXT_CHECK_IDS.filter(
    (id) =>
      (BASE.has(id) || (profileId !== null && WITH_PROFILE.has(id))) &&
      !(advice.has(id) && off.has(id)),
  );
}
