// One file of a reference manager to the entries a caller keeps: the complete records of document
// v2, or the records of document v5, which may lack a field.
import type { SourceTypeV5 } from "../document/index.ts";
import { parseBibtex } from "./bibtex.ts";
import { finish, finishEntry, finishRecord } from "./build.ts";
import { parseCslJson } from "./csl.ts";
import { parseRis } from "./ris.ts";
import type {
  Built,
  ImportFormat,
  Neutral,
  ParsedFile,
  ParsedRecords,
  ReadFile,
  SourceRecordDraft,
} from "./types.ts";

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
  return recordsOf(read(format, text, finishRecord));
}

/**
 * ED-FAK-04-SRV: the same file read into sources of every type of document v5. `written` says which
 * types a work may hold; an entry of another is read as `parseBibliographyRecords` reads it.
 */
export function parseBibliographyEntries(
  format: ImportFormat,
  text: string,
  written?: (type: SourceTypeV5) => boolean,
): ParsedRecords {
  return recordsOf(read(format, text, (neutral) => finishEntry(neutral, written)));
}

const recordsOf = (file: ReadFile<SourceRecordDraft>): ParsedRecords =>
  file.ok
    ? { ...file, entries: file.entries.map(({ index, kept }) => ({ index, draft: kept })) }
    : file;
