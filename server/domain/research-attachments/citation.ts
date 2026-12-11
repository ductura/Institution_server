// The reference of a research attachment for the list of literature and its
// citation in the text (SRV-PRILOZI-ISTR), derived from the description so the
// list and the submission package name the file the same way. The form follows
// the author-year style of the faculty's rules for data and software (APA 7,
// §10.9 and §10.10): authors, (year), title, (version), [kind]. An author is
// written as the student gave it ("Horvat, A."); the in-text citation takes
// the part before the first comma as the surname. Without a year the
// reference says "b. g." ("n.d." in English). Two authors are joined with
// "i" ("&"), three to twenty with commas and "i" before the last; in the text,
// three or more are "Prvi i sur." ("First et al."). Code is "[Softver]"
// ("[Computer software]").

import type { ResearchAttachmentKind } from "./file-type.ts";

export type CitationLanguage = "hr" | "en";

export type ResearchAttachmentCitation = {
  /** One entry of the list of literature. */
  readonly reference: string;
  /** The citation in the text, with parentheses. */
  readonly inText: string;
};

type CitedFields = {
  readonly kind: ResearchAttachmentKind;
  readonly title: string;
  readonly authors: readonly string[];
  readonly year: number | null;
  readonly versionLabel: string | null;
};

// The fixed words of the bibliographic form, not interface text.
const WORDS = {
  hr: {
    and: "i",
    others: "i sur.",
    noYear: "b. g.",
    version: "verzija",
    dataset: "Skup podataka",
    questionnaire: "Upitnik",
    code: "Softver",
  },
  en: {
    and: "&",
    others: "et al.",
    noYear: "n.d.",
    version: "Version",
    dataset: "Data set",
    questionnaire: "Questionnaire",
    code: "Computer software",
  },
} as const;

function surname(author: string): string {
  const comma = author.indexOf(",");
  return (comma > 0 ? author.slice(0, comma) : author).trim();
}

function authorList(authors: readonly string[], and: string): string {
  if (authors.length === 1) return authors[0]!;
  if (authors.length === 2) return `${authors[0]!} ${and} ${authors[1]!}`;
  return `${authors.slice(0, -1).join(", ")} ${and} ${authors[authors.length - 1]!}`;
}

/** A trailing full stop is not doubled: "Horvat, A." ends the author part as it is. */
function withStop(text: string): string {
  return /[.!?]$/u.test(text) ? text : `${text}.`;
}

export function researchAttachmentCitation(
  fields: CitedFields,
  language: CitationLanguage = "hr",
): ResearchAttachmentCitation {
  const words = WORDS[language];
  const year = fields.year === null ? words.noYear : String(fields.year);
  const version = fields.versionLabel === null ? "" : ` (${words.version} ${fields.versionLabel})`;
  const reference =
    `${withStop(authorList(fields.authors, words.and))} (${year}). ` +
    `${fields.title}${version} [${words[fields.kind]}].`;
  const first = surname(fields.authors[0]!);
  const cited =
    fields.authors.length === 1
      ? first
      : fields.authors.length === 2
        ? `${first} ${words.and} ${surname(fields.authors[1]!)}`
        : `${first} ${words.others}`;
  return { reference, inText: `(${cited}, ${year})` };
}
