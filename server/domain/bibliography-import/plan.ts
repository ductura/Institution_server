// What importing one file into a work does: which entries are added, which repeat a source that is
// already there (or an earlier entry of the file) and which cannot be a source. No I/O; the caller
// gives the ids and saves what is added.
import { MAX_DOCUMENT_SOURCES } from "../document/index.ts";
import { withId } from "./build.ts";
import { createDuplicateIndex, type Duplicate, type KnownSource } from "./duplicates.ts";
import { parseBibtex } from "./bibtex.ts";
import { parseCslJson } from "./csl.ts";
import { parseRis } from "./ris.ts";
import type { EntryRejection, ImportFormat, ImportedEntry, ParsedFile } from "./types.ts";
import type { DocumentSource } from "../document/index.ts";

export type ImportPlan =
  | {
      readonly ok: true;
      readonly added: readonly {
        readonly index: number;
        readonly record: DocumentSource;
        readonly entry: ImportedEntry;
      }[];
      readonly duplicates: readonly (Duplicate & { readonly index: number })[];
      readonly rejected: readonly EntryRejection[];
    }
  | { readonly ok: false; readonly reason: "unreadable" | "too_many_entries" | "empty" };

function parse(format: ImportFormat, text: string, today: string): ParsedFile {
  switch (format) {
    case "bibtex":
      return parseBibtex(text, today);
    case "ris":
      return parseRis(text, today);
    case "csl-json":
      return parseCslJson(text, today);
  }
}

/**
 * `existing` is the work's list now. An entry that repeats an earlier added entry of the same
 * file is a duplicate of it. When the list would pass `MAX_DOCUMENT_SOURCES`, the entries past it
 * are rejected as `list_full`. Reasons and indexes come out in the order of the file.
 */
export function planImport(input: {
  readonly format: ImportFormat;
  readonly text: string;
  readonly today: string;
  readonly existing: readonly KnownSource[];
  readonly newId: () => string;
}): ImportPlan {
  const parsed = parse(input.format, input.text, input.today);
  if (!parsed.ok) return parsed;
  const seen = createDuplicateIndex(input.existing);
  let count = input.existing.length;
  const added: { index: number; record: DocumentSource; entry: ImportedEntry }[] = [];
  const duplicates: (Duplicate & { index: number })[] = [];
  const rejected: EntryRejection[] = [...parsed.rejected];
  for (const { index, entry } of parsed.entries) {
    const same = seen.find({ doi: entry.doi, title: entry.draft.title });
    if (same !== null) {
      duplicates.push({ index, ...same });
      continue;
    }
    if (count >= MAX_DOCUMENT_SOURCES) {
      rejected.push({ index, reason: "list_full" });
      continue;
    }
    const record = withId(entry.draft, input.newId());
    seen.add({ id: record.id, doi: entry.doi, title: record.title });
    count += 1;
    added.push({ index, record, entry });
  }
  rejected.sort((a, b) => a.index - b.index);
  return { ok: true, added, duplicates, rejected };
}
