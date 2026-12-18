// UVOZ-VECI-PROJEKTNI-SRV: the size limit in force for an import of a document
// into a work and for an image of an assignment. The faculty's setting is read
// from `config/faculties/<slug>/import-limits.json` (it changes only through
// the owner's PR, OC-1); the slug and the work type come from the database in
// the caller's own transaction. The limit is never above the ceiling of the
// contract and the database, so a faculty can only lower it today; a higher
// value for project works waits, reported as capped, for a raised ceiling.
import { readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

import {
  createImportSizeContextReader,
  type ImportSizeContextReader,
  type WithActor,
} from "../../database/index.ts";
import {
  ceilingImportSizeLimit,
  IMPORT_SIZE_SETTING_FILE,
  IMPORT_SIZE_SETTING_MAX_BYTES,
  IMPORT_SIZE_SETTING_NONE,
  readImportSizeSetting,
  resolveImportSizeLimit,
  type ImportSizeLimit,
  type ImportSizeSetting,
} from "../../import/index.ts";

const FACULTY_SLUG = /^[a-z0-9-]{2,32}$/u;

/**
 * The setting of one faculty from `<root>/<slug>/import-limits.json`. No slug,
 * a bad slug, a missing, oversized or unreadable file, or invalid JSON sets
 * nothing: every limit is then the ceiling, as before this setting existed.
 */
export function readImportSizeSettingFile(root: string, slug: string | null): ImportSizeSetting {
  if (slug === null || !FACULTY_SLUG.test(slug)) return IMPORT_SIZE_SETTING_NONE;
  try {
    const path = join(root, slug, IMPORT_SIZE_SETTING_FILE);
    const metadata = statSync(path);
    if (!metadata.isFile() || metadata.size > IMPORT_SIZE_SETTING_MAX_BYTES) {
      return IMPORT_SIZE_SETTING_NONE;
    }
    return readImportSizeSetting(JSON.parse(readFileSync(path, "utf8")) as unknown);
  } catch {
    return IMPORT_SIZE_SETTING_NONE;
  }
}

export type ImportSizeLimiter = {
  forDocument(token: string, documentId: string): Promise<ImportSizeLimit | "unavailable">;
  forImage(token: string, assignmentId: string): Promise<ImportSizeLimit | "unavailable">;
};

/** Only the ceilings, with no database read: what holds when no faculty sets anything. */
export const CEILING_IMPORT_SIZE_LIMITER: ImportSizeLimiter = Object.freeze({
  forDocument: () => Promise.resolve(ceilingImportSizeLimit("document")),
  forImage: () => Promise.resolve(ceilingImportSizeLimit("image")),
});

export function createImportSizeLimiter(
  context: ImportSizeContextReader,
  setting: (slug: string | null) => ImportSizeSetting,
): ImportSizeLimiter {
  return {
    async forDocument(token, documentId) {
      const read = await context.byDocument(token, documentId);
      if (read.status !== "read") return "unavailable";
      return resolveImportSizeLimit(setting(read.slug), "document", read.workType);
    },
    async forImage(token, assignmentId) {
      const read = await context.byAssignment(token, assignmentId);
      if (read.status !== "read") return "unavailable";
      return resolveImportSizeLimit(setting(read.slug), "image", read.workType);
    },
  };
}

/** The limiter over main's withActor and the faculties' files under `root`. */
export function createImportSizeLimiterFor(
  main: { withActor: WithActor },
  root: string = resolve("config/faculties"),
): ImportSizeLimiter {
  return createImportSizeLimiter(createImportSizeContextReader(main.withActor), (slug) =>
    readImportSizeSettingFile(root, slug),
  );
}
