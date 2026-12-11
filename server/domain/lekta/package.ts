// SRV-M4-LEKTA-FPZG: the excerpt of the FPZG rule package taken from Lekta
// (read only, a fixed commit). Pure: no I/O. `parseLektaPackage` validates a
// parsed JSON value, the caller reads fpzg-v1.json (a JSON import in
// server code needs a lint exception, so none is made here), `ruleById` looks a rule up by its id.
import type { AppError, Result } from "../index.ts";

export type LektaSource = { datoteka: string; sha256: string; sourceId?: string };
export type LektaRule = {
  id: string;
  podrucje: string;
  opis: string;
  vrijednost: unknown;
  status: "potvrdeno" | "nepotvrdeno";
  izvor: { datoteka: string; lokator: string };
  // Present in per-profile packages (scripts/lekta-izvadak.ts); absent in FPZG v1.
  ruleId?: string;
  checkId?: string;
  label?: string;
  category?: string;
  modality?: string;
  quote?: string;
  sourceId?: string;
  sourcePage?: string | null;
  scored?: boolean;
};
export type LektaPackage = {
  packageVersion: string;
  lektaCommit: string;
  jezik: "hr";
  fakultet: string;
  izvori: LektaSource[];
  pravila: LektaRule[];
  profil?: string;
  // SRV-LEKTA-OSVJEZI: ids of the title-page template and the declaration of the profile's unit and
  // work type (null: none or not unique); absent in older packages.
  naslovnicaId?: string | null;
  izjavaId?: string | null;
};
export type LektaCatalog = Readonly<Record<string, LektaPackage>>;

const SEMVER = /^\d+\.\d+\.\d+$/;
const COMMIT = /^[0-9a-f]{12,40}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const RULE_ID = /^[a-z0-9_]+(\.[a-z0-9_]+)+$|^[a-z0-9]+(-[a-z0-9]+)*--[a-z0-9]+(-[a-z0-9]+)*$/;
const PROFILE_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const OPTIONAL_TEXT = [
  "ruleId",
  "checkId",
  "label",
  "category",
  "modality",
  "quote",
  "sourceId",
] as const;
const STATUSES = new Set(["potvrdeno", "nepotvrdeno"]);

const bad = (reason: string): Result<never> => ({
  ok: false,
  error: {
    code: "LEKTA_PACKAGE_INVALID",
    messageKey: "lekta.package.invalid",
    ...{ reason },
  } as AppError,
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";

export function parseLektaPackage(raw: unknown): Result<LektaPackage> {
  if (!isRecord(raw)) return bad("not an object");
  if (!text(raw.packageVersion) || !SEMVER.test(raw.packageVersion)) return bad("packageVersion");
  if (!text(raw.lektaCommit) || !COMMIT.test(raw.lektaCommit)) return bad("lektaCommit");
  if (raw.jezik !== "hr") return bad("jezik");
  if (!text(raw.fakultet)) return bad("fakultet");
  if (!Array.isArray(raw.izvori) || raw.izvori.length === 0) return bad("izvori");
  const files = new Set<string>();
  const izvori: LektaSource[] = [];
  for (const item of raw.izvori as unknown[]) {
    if (!isRecord(item) || !text(item.datoteka) || !text(item.sha256) || !SHA256.test(item.sha256))
      return bad("izvor");
    if (item.sourceId !== undefined && !text(item.sourceId)) return bad("izvor sourceId");
    if (files.has(item.datoteka)) return bad(`duplicate izvor ${item.datoteka}`);
    files.add(item.datoteka);
    izvori.push({
      datoteka: item.datoteka,
      sha256: item.sha256,
      ...(item.sourceId === undefined ? {} : { sourceId: item.sourceId }),
    });
  }
  if (!Array.isArray(raw.pravila) || raw.pravila.length === 0) return bad("pravila");
  const ids = new Set<string>();
  const pravila: LektaRule[] = [];
  for (const item of raw.pravila as unknown[]) {
    if (!isRecord(item)) return bad("rule");
    if (!text(item.id) || !RULE_ID.test(item.id)) return bad("rule id");
    if (ids.has(item.id)) return bad(`duplicate rule ${item.id}`);
    ids.add(item.id);
    if (!text(item.podrucje) || !text(item.opis)) return bad(`rule ${item.id} text`);
    if (typeof item.status !== "string" || !STATUSES.has(item.status))
      return bad(`rule ${item.id} status`);
    if (item.vrijednost === undefined) return bad(`rule ${item.id} vrijednost`);
    const izvor = item.izvor;
    if (!isRecord(izvor) || !text(izvor.datoteka) || !text(izvor.lokator))
      return bad(`rule ${item.id} izvor`);
    if (!files.has(izvor.datoteka)) return bad(`rule ${item.id} cites an unlisted file`);
    const extra: Partial<LektaRule> = {};
    for (const key of OPTIONAL_TEXT) {
      const v = item[key];
      if (v === undefined) continue;
      if (!text(v)) return bad(`rule ${item.id} ${key}`);
      extra[key] = v;
    }
    if (item.sourcePage !== undefined) {
      if (item.sourcePage !== null && !text(item.sourcePage))
        return bad(`rule ${item.id} sourcePage`);
      extra.sourcePage = item.sourcePage;
    }
    if (item.scored !== undefined) {
      if (typeof item.scored !== "boolean") return bad(`rule ${item.id} scored`);
      extra.scored = item.scored;
    }
    pravila.push({
      ...extra,
      id: item.id,
      podrucje: item.podrucje,
      opis: item.opis,
      vrijednost: structuredClone(item.vrijednost),
      status: item.status as LektaRule["status"],
      izvor: { datoteka: izvor.datoteka, lokator: izvor.lokator },
    });
  }
  if (raw.profil !== undefined && (!text(raw.profil) || !PROFILE_ID.test(raw.profil)))
    return bad("profil");
  const links: Pick<LektaPackage, "naslovnicaId" | "izjavaId"> = {};
  for (const key of ["naslovnicaId", "izjavaId"] as const) {
    const v = raw[key];
    if (v === undefined) continue;
    if (v !== null && (!text(v) || !PROFILE_ID.test(v))) return bad(key);
    links[key] = v;
  }
  return {
    ok: true,
    value: {
      ...(raw.profil === undefined ? {} : { profil: raw.profil }),
      ...links,
      packageVersion: raw.packageVersion,
      lektaCommit: raw.lektaCommit,
      jezik: "hr",
      fakultet: raw.fakultet,
      izvori,
      pravila,
    },
  };
}

export function ruleById(pkg: LektaPackage, id: string): LektaRule | undefined {
  return pkg.pravila.find((rule) => rule.id === id);
}

/**
 * Catalogue of per-profile packages keyed by profile id. `profileIds` is the
 * allowed key set (LEKTA_PROFILE_IDS); a key outside it, or a package whose own
 * `profil` differs from its key, makes the whole catalogue invalid.
 */
export function parseLektaCatalog(
  raw: unknown,
  profileIds: readonly string[],
): Result<LektaCatalog> {
  if (!isRecord(raw)) return bad("catalog not an object");
  const allowed = new Set(profileIds);
  const catalog: Record<string, LektaPackage> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!allowed.has(key)) return bad(`unknown profile ${key}`);
    const parsed = parseLektaPackage(value);
    if (!parsed.ok) return parsed;
    if (parsed.value.profil !== key) return bad(`profil of ${key} differs from its key`);
    catalog[key] = parsed.value;
  }
  return { ok: true, value: Object.freeze(catalog) };
}

/** Sources whose recorded sha256 differs from `actual` (path to sha256); a missing path counts as drift. */
export function lektaDrift(pkg: LektaPackage, actual: Readonly<Record<string, string>>): string[] {
  return pkg.izvori.filter((s) => actual[s.datoteka] !== s.sha256).map((s) => s.datoteka);
}
