import {
  fitsDefinition,
  isInstitutionNetworkKey,
  personalReadHolds,
  SETTINGS_CATALOGUE,
} from "../../domain/index.ts";

import type { WithActor } from "../index.ts";

export {
  createIdleMinutesFor,
  IDLE_MINUTES_CACHE_CAPACITY,
  IDLE_MINUTES_CACHE_MS,
} from "./session-idle.ts";
export { createRateLimitSettingsReader, type RateLimitSettingsReader } from "./rate-limits.ts";
export {
  readPersonalSettings,
  writePersonalSettings,
  type PersonalSettingRow,
  type PersonalSettingsRead,
  type PersonalSettingsWrite,
  type PersonalSettingWrite,
} from "./personal.ts";
export {
  readAssignmentCitationStyle,
  readAssignmentSubmissionCitationStyles,
  readAssignmentSubmittedCitationStyle,
  printVersionOf,
  readExportCitationStyle,
  readMySubmittedCitationStyle,
  readSubmittedRevisionStyles,
  readWorkCitationStyle,
  readWorkSubmissionCitationStyles,
  readWorkSubmittedCitationStyle,
  type CitationStyleOutcome,
  type PrintVersion,
  type SubmissionCitationStyle,
  type SubmissionCitationStylesOutcome,
  type SubmittedCitationStyleOutcome,
  type SubmittedRevisionStyle,
} from "./citation-style.ts";
export { readTextCheckConfig, type TextCheckConfig } from "./text-check-config.ts";
export {
  readFacultyFormat,
  readRepositoryRequired,
  readSubmittedFacultyFormat,
  type FacultyFormat,
} from "./faculty-format.ts";
export { readSubmittedRules, rulesInForce, type SubmittedRules } from "./submitted-rules.ts";

export const settingsCatalogue = { keys: SETTINGS_CATALOGUE };

type SettingRow = {
  key: string | null;
  value: unknown;
  bound: unknown;
  updated_at: Date | null;
  editorOnly?: boolean;
};
const READ_SQL = "SELECT key, value, bound, updated_at FROM settings.read_values($1, $2::uuid)";
const READ_INSTITUTION_SQL = `SELECT editor_only AS "editorOnly", key, value, bound, updated_at
  FROM settings.read_institution_values() ORDER BY key`;
const EDITOR_KEYS = new Set(["citation.style", "lekta.profile"]);
const REFUSALS = new Map<unknown, 401 | 404 | 422>([
  ["ZD401", 401],
  ["ZD403", 404],
  ["ZD422", 422],
] as const);

export async function readSettingsValues(
  withActor: WithActor,
  token: string,
  level: string,
  course: string | null,
) {
  const institution = level === "institution" && course === null;
  let rows: SettingRow[];
  let above: SettingRow[] = [];
  try {
    rows = await withActor(token, async (tx) => {
      if (!institution) return (await tx.query<SettingRow>(READ_SQL, [level, course])).rows;
      const own = (await tx.query<SettingRow>(READ_INSTITUTION_SQL)).rows;
      // ARH-S5: only the institution's administrator is shown the network
      // keys, and may read the application-wide row they inherit.
      if (own[0]?.editorOnly === false)
        above = (await tx.query<SettingRow>(READ_SQL, ["network_security", null])).rows;
      return own;
    });
  } catch (error) {
    const status = REFUSALS.get((error as { code?: unknown } | null)?.code);
    if (status === undefined) throw error;
    return { status };
  }

  const editorOnly = rows[0]?.editorOnly;
  if (institution && typeof editorOnly !== "boolean")
    throw new Error("missing institution settings scope");

  const definitions = SETTINGS_CATALOGUE.filter(
    (entry) =>
      entry.levels.some((item) => item === level) && (!editorOnly || EDITOR_KEYS.has(entry.key)),
  );
  // A key shared with a higher level needs a scoped read of that level's
  // values and bounds before its inherited value can be returned. The one
  // exception is a personal key the institution may also set
  // (POST-SRV-USTANOVA-ZADANO): the institution holds it only as a lock on the
  // catalogue's default (checkSettingWrite), so the default is what is
  // inherited at either level (personalReadHolds). The other is a key shared
  // with network_security (ARH-S5): the institution inherits the row read
  // above, and network_security, the highest level, inherits the default.
  const network = definitions.filter(isInstitutionNetworkKey);
  if (!personalReadHolds(definitions.filter((entry) => !network.includes(entry)))) {
    throw new Error("settings inheritance requires a read of higher levels");
  }
  const inherited = definitions.map((definition) => {
    const { key, default: value } = definition;
    const row = network.includes(definition) ? above.find((entry) => entry.key === key) : undefined;
    if (row === undefined) return { key, value, source: "default", bound: null };
    // A bound may be stored without a value: the default then holds inside it.
    return fitsDefinition(definition, row.value)
      ? { key, value: row.value, source: "network_security", bound: row.bound }
      : { key, value, source: "default", bound: row.bound };
  });
  const values = rows.flatMap(({ key, value, bound, updated_at: updatedAt }) => {
    // A successful institutional read with no stored values has only a scope row.
    if (institution && key === null && updatedAt === null) return [];
    if (key === null || updatedAt === null || (editorOnly && !EDITOR_KEYS.has(key))) {
      throw new Error("invalid settings row for the authorized scope");
    }
    return [{ key, value, bound, updatedAt: updatedAt.toISOString() }];
  });
  return { status: 200 as const, body: { level, course, values, inherited } };
}
