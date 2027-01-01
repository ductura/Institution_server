// ED-NOV-02-SRV: what a faculty asks of the details that go with a work into a repository, as its
// Lekta package says it: how long the abstract may be and in which languages, and how many keywords.
// Only confirmed rules count: an unverified value is never presented as the faculty's (format.ts).
// The answer informs the student; nothing is ever refused because of it.
import type { LektaRule } from "./package.ts";
import type { LektaRules } from "./history.ts";

export const REPOSITORY_REQUIRED_TEXT_MAX = 300;
/** More than the rules of any profile give (repository-required.test.ts). */
export const REPOSITORY_REQUIRED_MAX = 8;

export type RepositoryRequired = {
  field: "abstracts" | "keywords";
  /** ISO 639 codes; empty: the rule names no language, or "the language of the work". */
  languages: string[];
  min: number | null;
  max: number | null;
  /** Characters count with the spaces. */
  unit: "words" | "characters" | "items";
  /** The faculty recommends it, and does not ask for it. */
  recommended: boolean;
  /** The rule in the words of Lekta. */
  text: string;
  source: { title: string; locator: string | null };
};

const LANGUAGES = ["hr", "en"] as const;
// "hr+foreign": Croatian and a foreign language the student picks, so only hr has a code.
const KEYWORD_LANGUAGES: Readonly<Record<string, readonly string[]>> = {
  hr: ["hr"],
  "hr+en": ["hr", "en"],
  "hr+foreign": ["hr"],
  work: [],
};

const bound = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
const fieldsOf = (rule: LektaRule): Record<string, unknown> =>
  typeof rule.vrijednost === "object" && rule.vrijednost !== null
    ? (rule.vrijednost as Record<string, unknown>)
    : {};
const cut = (text: string): string =>
  [...text.trim()].slice(0, REPOSITORY_REQUIRED_TEXT_MAX).join("");

/** What every entry says about the rule it comes from. */
function saidBy(rule: LektaRule): Pick<RepositoryRequired, "recommended" | "text" | "source"> {
  const { datoteka, lokator } = rule.izvor;
  const file = datoteka.split("/").at(-1)!;
  const locator = cut(lokator);
  return {
    recommended: rule.modality === "recommendation",
    text: cut(rule.label ?? rule.opis),
    source: {
      title: cut(rule.sourceId ?? file.replace(/\.[a-z0-9]+$/i, "")),
      // A few packages repeat the name of the check where the place in the document belongs.
      locator: locator === "" || locator === rule.checkId ? null : locator,
    },
  };
}

function abstractsOf(rules: readonly LektaRule[]): RepositoryRequired[] {
  const found: RepositoryRequired[] = [];
  for (const rule of rules) {
    const value = fieldsOf(rule);
    for (const language of LANGUAGES)
      for (const [unit, suffix] of [
        ["words", ""],
        ["characters", "Chars"],
      ] as const) {
        const min = bound(value[`${language}Min${suffix}`]);
        const max = bound(value[`${language}Max${suffix}`]);
        if (min !== null || max !== null)
          found.push({
            field: "abstracts",
            languages: [language],
            min,
            max,
            unit,
            ...saidBy(rule),
          });
      }
  }
  // "In Croatian and English" still asks for a language whose length no rule bounds.
  const both = rules.find((rule) => fieldsOf(rule).bilingual === true);
  const open = LANGUAGES.filter((language) => !found.some((r) => r.languages.includes(language)));
  if (both !== undefined && open.length > 0)
    found.push({
      field: "abstracts",
      languages: open,
      min: null,
      max: null,
      unit: "words",
      ...saidBy(both),
    });
  return found;
}

function keywordsOf(
  count: LektaRule | undefined,
  language: LektaRule | undefined,
): RepositoryRequired[] {
  const min = count === undefined ? null : bound(fieldsOf(count).min);
  const max = count === undefined ? null : bound(fieldsOf(count).max);
  const code = typeof language?.vrijednost === "string" ? language.vrijednost : "";
  const languages = Object.hasOwn(KEYWORD_LANGUAGES, code) ? KEYWORD_LANGUAGES[code]! : [];
  // The rule on the number says more than the one on the language, so its words go out.
  const rule = min === null && max === null ? language : count;
  if (rule === undefined || (rule === language && languages.length === 0 && code !== "work"))
    return [];
  return [
    { field: "keywords", languages: [...languages], min, max, unit: "items", ...saidBy(rule) },
  ];
}

export function repositoryRequiredOf(rules: LektaRules): RepositoryRequired[] {
  const of = (checkId: string) =>
    rules.pravila.filter((rule) => rule.checkId === checkId && rule.status === "potvrdeno");
  return [
    ...abstractsOf(of("abstract-length")),
    ...keywordsOf(of("keywords")[0], of("keyword-languages")[0]),
  ];
}
