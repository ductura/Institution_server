// The description of a research attachment (SRV-PRILOZI-ISTR): what the
// student says of the file, from which the reference in the list of
// literature is derived, and whether the file goes with the submission. The
// database checks the same shape again (institution.research_attachment_
// description_ok, migration 20261222200000). Here text is trimmed and an empty
// optional field becomes null, so the database only sees the trimmed form.

export type ResearchAttachmentDescription = {
  readonly title: string;
  readonly authors: readonly string[];
  /** 1900 to 2100, or null for "b. g." (no year). */
  readonly year: number | null;
  readonly versionLabel: string | null;
  readonly description: string | null;
  readonly license: string | null;
  readonly includeInSubmission: boolean;
};

export const DESCRIPTION_LIMITS = {
  title: 300,
  author: 200,
  authors: 20,
  versionLabel: 50,
  description: 2000,
  license: 100,
  minYear: 1900,
  maxYear: 2100,
} as const;

/** Any C0 or C1 control character, or DEL. */
const CONTROL = {
  test: (text: string): boolean =>
    [...text].some((char) => {
      const code = char.codePointAt(0)!;
      return code < 0x20 || (code >= 0x7f && code <= 0x9f);
    }),
};

const length = (value: string): number => [...value].length;

/** Trimmed text of 1 to max characters without control characters; undefined when it is not. */
function requiredText(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim().normalize("NFC");
  return text.length >= 1 && length(text) <= max && !CONTROL.test(text) ? text : undefined;
}

/** Like requiredText, but null, an absent field and blank text are null. */
function optionalText(value: unknown, max: number): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  if (value.trim() === "") return null;
  return requiredText(value, max);
}

/** The checked, trimmed description, or undefined for any field that is not allowed. */
export function checkResearchAttachmentDescription(
  input: unknown,
): ResearchAttachmentDescription | undefined {
  if (input === null || typeof input !== "object" || Array.isArray(input)) return undefined;
  const value = input as Record<string, unknown>;
  const title = requiredText(value.title, DESCRIPTION_LIMITS.title);
  const versionLabel = optionalText(value.versionLabel, DESCRIPTION_LIMITS.versionLabel);
  const description = optionalText(value.description, DESCRIPTION_LIMITS.description);
  const license = optionalText(value.license, DESCRIPTION_LIMITS.license);
  const year = value.year ?? null;
  if (
    title === undefined ||
    versionLabel === undefined ||
    description === undefined ||
    license === undefined ||
    typeof value.includeInSubmission !== "boolean" ||
    !Array.isArray(value.authors) ||
    value.authors.length < 1 ||
    value.authors.length > DESCRIPTION_LIMITS.authors ||
    (year !== null &&
      (typeof year !== "number" ||
        !Number.isInteger(year) ||
        year < DESCRIPTION_LIMITS.minYear ||
        year > DESCRIPTION_LIMITS.maxYear))
  ) {
    return undefined;
  }
  const authors: string[] = [];
  for (const author of value.authors) {
    const name = requiredText(author, DESCRIPTION_LIMITS.author);
    if (name === undefined) return undefined;
    authors.push(name);
  }
  return {
    title,
    authors,
    year: year as number | null,
    versionLabel,
    description,
    license,
    includeInSubmission: value.includeInSubmission,
  };
}
