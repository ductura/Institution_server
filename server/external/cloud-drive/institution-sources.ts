// The switch of an institution per import source (PROC-DRIVE-PREKIDAC-SRV,
// point 5 of the PROC-DRIVE-SRV plan; D-198 t. 1). An institution turns each
// cloud source on or off for itself; the default is OFF, so an institution
// without a file, with a file that is not exactly this shape, or in the
// production image (which carries no config directory) offers no source.
// The switch is a second condition next to the server's OAuth client
// (config.ts): a source is usable only when both hold.
//
// File: `config/faculties/<faculty>/import-sources.json`, read once when the
// composition is built, closed shape, small. Nothing at runtime changes it;
// like the AI switch (OC-1) it changes through a reviewed PR.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import type { CloudProvider } from "./config.ts";

export const IMPORT_SOURCES_FORMAT = "ductura-import-sources-v1";
export const IMPORT_SOURCES_FILE = "import-sources.json";
export const IMPORT_SOURCES_MAX_BYTES = 4 * 1024;
const SLUG = /^[a-z0-9-]{2,32}$/u;

/** A source name of the setting; `microsoft` covers OneDrive and SharePoint. */
export const IMPORT_SOURCES: readonly CloudProvider[] = Object.freeze(["google", "microsoft"]);

export type InstitutionImportSources = {
  /** Whether the institution with this slug turned the source on; off without a valid setting. */
  isOn(institutionSlug: string | null, source: CloudProvider): boolean;
};

type Setting = Readonly<Record<CloudProvider, boolean>>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const sameKeys = (value: Record<string, unknown>, keys: readonly string[]) => {
  const own = Object.keys(value);
  return own.length === keys.length && keys.every((key) => Object.hasOwn(value, key));
};

/** The setting of one faculty from a parsed value, or null when it is not exactly the shape. */
export function parseImportSources(value: unknown, faculty: string): Setting | null {
  if (!isRecord(value) || !sameKeys(value, ["format", "version", "faculty", "sources"]))
    return null;
  const { format, version, faculty: named, sources } = value;
  if (format !== IMPORT_SOURCES_FORMAT || named !== faculty) return null;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 1) return null;
  if (!isRecord(sources) || !sameKeys(sources, IMPORT_SOURCES)) return null;
  const { google, microsoft } = sources;
  if (typeof google !== "boolean" || typeof microsoft !== "boolean") return null;
  return Object.freeze({ google, microsoft });
}

/** The switches over settings already parsed; for tests and `readInstitutionImportSources`. */
export function institutionImportSourcesOf(
  bySlug: ReadonlyMap<string, Setting>,
): InstitutionImportSources {
  const copy = new Map(bySlug);
  return Object.freeze({
    isOn: (slug: string | null, source: CloudProvider) =>
      slug !== null && SLUG.test(slug) && copy.get(slug)?.[source] === true,
  });
}

/** Every `<root>/<slug>/import-sources.json`; a missing directory or a bad file is off. */
export function readInstitutionImportSources(root: string): InstitutionImportSources {
  let names: string[];
  try {
    names = readdirSync(root);
  } catch {
    names = [];
  }
  const found = new Map<string, Setting>();
  for (const slug of names.sort()) {
    if (!SLUG.test(slug)) continue;
    try {
      const path = join(root, slug, IMPORT_SOURCES_FILE);
      const metadata = statSync(path);
      if (!metadata.isFile() || metadata.size > IMPORT_SOURCES_MAX_BYTES) continue;
      const setting = parseImportSources(JSON.parse(readFileSync(path, "utf8")) as unknown, slug);
      if (setting !== null) found.set(slug, setting);
    } catch {
      // No file or not JSON: no setting, so off.
    }
  }
  return institutionImportSourcesOf(found);
}
