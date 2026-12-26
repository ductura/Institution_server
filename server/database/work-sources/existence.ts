// NF-IZVORI-PROVJERA: the fact about one source of a work against a catalogue record: found,
// not found, or "the data do not match" (title, author, year). A fact, not a verdict and not a
// percentage (C-6..C-9); the student and the teacher see the same one. Nothing here is a
// judgement of the student: a catalogue can be wrong or incomplete.

/** What a catalogue answered for the identifier (a structural copy of the lookup's metadata). */
export type CatalogueRecord = {
  readonly title: string;
  readonly authors: readonly { readonly name: string; readonly family?: string }[];
  readonly year?: number;
};

/** The parts of a stored source the comparison reads; what the source lacks is not compared. */
export type StoredSource = {
  readonly record: {
    readonly title: string;
    readonly year?: number | undefined;
    readonly authors?:
      | readonly (
          | { readonly kind: "person"; readonly family: string; readonly given: string }
          | { readonly kind: "organization"; readonly name: string }
        )[]
      | undefined;
  };
};

export type SourceDifference = "title" | "author" | "year";

export type SourceExistence =
  | { readonly status: "found" | "not_found"; readonly differences: readonly [] }
  | { readonly status: "mismatch"; readonly differences: readonly SourceDifference[] };

/** Lowercase, no accents, no punctuation, single spaces: "Šoljan, A." and "soljan a" are one. */
export function normalizeForComparison(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/\u0111/gu, "d")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function sameTitle(stored: string, found: string): boolean {
  const a = normalizeForComparison(stored);
  const b = normalizeForComparison(found);
  if (a === "" || b === "") return false;
  // A catalogue often holds the title with a subtitle the student left out, or the reverse.
  return a === b || a.startsWith(`${b} `) || b.startsWith(`${a} `);
}

function sameAuthors(
  stored: NonNullable<StoredSource["record"]["authors"]>,
  found: CatalogueRecord["authors"],
) {
  // A catalogue record without authors says nothing about them: no difference is claimed.
  if (found.length === 0) return true;
  const names = found.map((author) => normalizeForComparison(author.family ?? author.name));
  const full = found.map((author) => normalizeForComparison(author.name));
  return stored.every((author) => {
    if (author.kind === "person") {
      const family = normalizeForComparison(author.family);
      // A multi-word family name ("de la Fuente") is a run of words of a full name.
      return names.includes(family) || full.some((name) => ` ${name} `.includes(` ${family} `));
    }
    const name = normalizeForComparison(author.name);
    // On a word boundary, like the family name: "EU" is not a part of "Eurostat".
    return full.some((candidate) => candidate === name || ` ${candidate} `.includes(` ${name} `));
  });
}

/** Compares a stored source with what the catalogue holds for its DOI or ISBN; null = no record. */
export function compareWithCatalogue(
  source: StoredSource,
  found: CatalogueRecord | null,
): SourceExistence {
  if (found === null) return { status: "not_found", differences: [] };
  const differences: SourceDifference[] = [];
  if (!sameTitle(source.record.title, found.title)) differences.push("title");
  if (!sameAuthors(source.record.authors ?? [], found.authors)) differences.push("author");
  const { year } = source.record;
  if (year !== undefined && found.year !== undefined && found.year !== year) {
    differences.push("year");
  }
  return differences.length === 0
    ? { status: "found", differences: [] }
    : { status: "mismatch", differences };
}
