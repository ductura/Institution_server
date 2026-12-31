// ED-FAK-04-SRV (document v5 §2.12.1): the printed details of the source types only v5 has. No
// style of ours has a rule for them, so every style prints the same parts in the same order, and
// `SOURCE_TYPES_WITHOUT_STYLE_RULE` says so to whoever shows the text. Pure.
import {
  ADDED_SOURCE_TYPES,
  type SourceType,
  type SourceTypeV5,
  type ThesisKind,
} from "../document/index.ts";
import type { IncompleteSource, Person } from "./types.ts";

/** The types whose entry follows no rule of the style, only the general order below. */
export const SOURCE_TYPES_WITHOUT_STYLE_RULE: readonly SourceTypeV5[] = ADDED_SOURCE_TYPES;

/** What a thesis was written for and the note of an interview; interface text, from locales/. */
export type SourceKindWords = Readonly<Record<ThesisKind | "interview", string>>;

export type AddedSourceType = Exclude<SourceTypeV5, SourceType>;

/** How a style writes a date and a person; the parts themselves are the same everywhere. */
type Written = { readonly date: (iso: string) => string; readonly person: (one: Person) => string };

/** The parts that are there, in order, without what they lack; the title and the link are not here. */
export function addedDetails(
  type: AddedSourceType,
  s: IncompleteSource,
  { date, person }: Written,
): string[] {
  const parts = (): (string | undefined)[] => {
    switch (type) {
      case "thesis":
        return [s.kindWord, s.institution, s.place];
      case "legislation":
        return [
          [s.gazette, s.gazetteIssue].filter(Boolean).join(" "),
          s.celex && `CELEX ${s.celex}`,
          s.eli,
        ];
      case "caseLaw":
        return [s.court, s.caseNumber, s.decisionDate && date(s.decisionDate), s.ecli];
      case "archival":
        return [s.archive, s.collection, s.signature];
      case "standard":
        return [s.standardNumber, s.publisher];
      case "patent":
        return [s.patentNumber, s.office];
      case "dataset":
        return [s.repository, s.version];
      case "software":
        return [s.publisher, s.version];
      case "interview":
        return [
          s.kindWord,
          ...(s.interviewer ?? []).map(person),
          s.interviewDate && date(s.interviewDate),
        ];
      case "artwork":
        return [s.medium, s.holder];
      case "audiovisual":
        return [s.medium, s.publisher, s.duration];
    }
  };
  return parts().flatMap((part) => (part?.trim() ? [part.trim()] : []));
}

/** The word of a thesis or an interview, for `kindWord` of a printed source. */
export function kindWordOf(
  source: { readonly type: SourceTypeV5; readonly thesisKind?: ThesisKind },
  words: SourceKindWords,
): string | undefined {
  if (source.type === "interview") return words.interview;
  return source.thesisKind && words[source.thesisKind];
}
