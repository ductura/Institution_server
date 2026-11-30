/**
 * The institution's switch of the autotyper flag (A1-AUTOTIPKAC-ZASTAVICA,
 * C14): off by default.
 *
 * `config/faculties/<faculty>/autotyper-flag.json` is exactly
 * `{format: "ductura-faculty-autotyper-flag-v1", enabled: true | false}`. The
 * flag is on only for exactly that object with `enabled` exactly `true`;
 * anything else (a missing file, a typo, an extra key, another format) is off.
 * The file changes only through the owner's PR. This module reads one file
 * under a root it is given; it reads no environment and opens no network.
 */
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export const AUTOTYPER_SETTING_FORMAT = "ductura-faculty-autotyper-flag-v1";
export const AUTOTYPER_SETTING_FILE = "autotyper-flag.json";
export const AUTOTYPER_SETTING_MAX_BYTES = 1024;
const FACULTY_SLUG = /^[a-z0-9-]{2,32}$/u;

export type AutotyperSetting = { readonly enabled: boolean };

/** Off: the default for every institution. */
export const AUTOTYPER_SETTING_OFF: AutotyperSetting = Object.freeze({ enabled: false });
const ON: AutotyperSetting = Object.freeze({ enabled: true });

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** The setting from a parsed configuration value; anything unexpected is off. */
export function readAutotyperSetting(value: unknown): AutotyperSetting {
  if (!isPlainObject(value)) return AUTOTYPER_SETTING_OFF;
  if (Object.getOwnPropertySymbols(value).length > 0) return AUTOTYPER_SETTING_OFF;
  const keys = Object.keys(value).sort();
  if (keys.length !== 2 || keys[0] !== "enabled" || keys[1] !== "format") {
    return AUTOTYPER_SETTING_OFF;
  }
  if (value.format !== AUTOTYPER_SETTING_FORMAT) return AUTOTYPER_SETTING_OFF;
  return value.enabled === true ? ON : AUTOTYPER_SETTING_OFF;
}

/**
 * The setting of one faculty from `<root>/<slug>/autotyper-flag.json`. No
 * slug, a bad slug, a missing, oversized or unreadable file, or invalid JSON
 * is off.
 */
export function readAutotyperSettingFile(root: string, slug: string | null): AutotyperSetting {
  if (slug === null || !FACULTY_SLUG.test(slug)) return AUTOTYPER_SETTING_OFF;
  try {
    const path = join(root, slug, AUTOTYPER_SETTING_FILE);
    const metadata = statSync(path);
    if (!metadata.isFile() || metadata.size > AUTOTYPER_SETTING_MAX_BYTES) {
      return AUTOTYPER_SETTING_OFF;
    }
    return readAutotyperSetting(JSON.parse(readFileSync(path, "utf8")) as unknown);
  } catch {
    return AUTOTYPER_SETTING_OFF;
  }
}
