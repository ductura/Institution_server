// One file of a reference manager to the entries a caller keeps: the complete records of document
// v2, or the records of document v5, which may lack a field.
import { parseBibtex } from "./bibtex.ts";
import { finish, finishRecord } from "./build.ts";
import { parseCslJson } from "./csl.ts";
import { parseRis } from "./ris.ts";
import type { Built, ImportFormat, Neutral, ParsedFile, ParsedRecords, ReadFile } from "./types.ts";

function read<Kept>(
  format: ImportFormat,
  text: string,
  build: (neutral: Neutral) => Built<Kept>,
): ReadFile<Kept> {
  switch (format) {
    case "bibtex":
      return parseBibtex(text, build);
    case "ris":
      return parseRis(text, build);
    case "csl-json":
      return parseCslJson(text, build);
  }
}

/** Reads one file of a reference manager. `today` is a calendar date (YYYY-MM-DD). */
export function parseBibliography(format: ImportFormat, text: string, today: string): ParsedFile {
  const file = read(format, text, (neutral) => finish(neutral, today));
  if (!file.ok) return file;
  return { ...file, entries: file.entries.map(({ index, kept }) => ({ index, entry: kept })) };
}

/**
 * ED-POB-26-SRV: the same file read into the records of document v5. An entry without an author, a
 * year or a field of its type is kept without it; only one with no title is refused for a gap.
 */
export function parseBibliographyRecords(format: ImportFormat, text: string): ParsedRecords {
  const file = read(format, text, finishRecord);
  if (!file.ok) return file;
  return { ...file, entries: file.entries.map(({ index, kept }) => ({ index, draft: kept })) };
}
