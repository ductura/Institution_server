// LEKTA-PRAVILA-PRI-PREDAJI (DAN-1671): the rules of every Lekta release the server has served.
// A submitted work keeps the rules that held when it was submitted, so taking a new release into
// paketi/ first writes to history.json what it changes: for each profile the rules that are new,
// the old text of those that changed or went, and nothing for a profile that stayed as it was.
// scripts/lekta-povijest.ts writes the entries; tests/unit/lekta/history.test.ts fails while the
// chain does not end at the release in paketi/ or an entry no longer gives the rules it was made of.
import { LEKTA_CATALOG } from "./catalog.ts";
import history from "./history.json" with { type: "json" };
import type { LektaCatalog, LektaPackage, LektaRule } from "./package.ts";

/** What format-rules and the exports read of a package; the sources it cites are not kept. */
export type LektaRules = Pick<
  LektaPackage,
  "packageVersion" | "pravila" | "naslovnicaId" | "izjavaId"
>;

/** A profile in an older release, as a difference from the next one; null: it was not there yet. */
export type LektaPastProfile = {
  /** Ids of the rules the next release added. */
  readonly added?: readonly string[];
  /** The rules the next release changed or removed, as they were. */
  readonly old?: readonly LektaRule[];
  /** The ids in their order, only when the two above do not give it. */
  readonly order?: readonly string[];
  readonly naslovnicaId?: string | null;
  readonly izjavaId?: string | null;
} | null;

export type LektaPastRelease = {
  readonly commit: string;
  readonly packageVersion: string;
  /** The commit of the release that followed. */
  readonly next: string;
  /** SHA-256 of the rules of all profiles of this release (scripts/lekta-povijest.ts). */
  readonly sha256: string;
  /** The source documents the next release only stored in another format: its path, then the path here. */
  readonly documents?: Readonly<Record<string, string>>;
  readonly profiles: Readonly<Record<string, LektaPastProfile>>;
};

/** The release of the submissions that recorded none: the only one the server had served by then. */
export const LEKTA_FIRST_RELEASE = "272ea0f90c42";

/** The releases before the one in paketi/, oldest first. */
export const LEKTA_HISTORY = history as unknown as readonly LektaPastRelease[];

/** The rules with the paths of their source documents as they were in the older release. */
export function withPastDocuments<T extends Pick<LektaRules, "pravila">>(
  rules: T,
  documents: Readonly<Record<string, string>> | undefined,
): T {
  if (documents === undefined) return rules;
  const pravila = rules.pravila.map((rule) => {
    const { datoteka } = rule.izvor;
    const was = Object.hasOwn(documents, datoteka) ? documents[datoteka] : undefined;
    return was === undefined ? rule : { ...rule, izvor: { ...rule.izvor, datoteka: was } };
  });
  return { ...rules, pravila };
}

/** The rules of a profile in the older release, from those of the next one. */
export function pastRules(
  following: LektaRules | null,
  release: Pick<LektaPastRelease, "packageVersion" | "documents">,
  past: LektaPastProfile | undefined,
): LektaRules | null {
  if (past === null) return null;
  const next = following === null ? null : withPastDocuments(following, release.documents);
  const { packageVersion } = release;
  if (past === undefined) return next === null ? null : { ...next, packageVersion };
  const added = new Set(past.added);
  const old = new Map((past.old ?? []).map((rule) => [rule.id, rule]));
  const kept = (next?.pravila ?? []).filter((rule) => !added.has(rule.id));
  const ids = new Set(kept.map((rule) => rule.id));
  let pravila = [
    ...kept.map((rule) => old.get(rule.id) ?? rule),
    ...[...old.values()].filter((rule) => !ids.has(rule.id)),
  ];
  if (past.order !== undefined) {
    const byId = new Map(pravila.map((rule) => [rule.id, rule]));
    pravila = past.order.flatMap((id) => byId.get(id) ?? []);
    if (pravila.length !== byId.size) throw new Error("Lekta history: order");
  }
  return {
    packageVersion,
    pravila,
    naslovnicaId:
      (past.naslovnicaId === undefined ? next?.naslovnicaId : past.naslovnicaId) ?? null,
    izjavaId: (past.izjavaId === undefined ? next?.izjavaId : past.izjavaId) ?? null,
  };
}

/** The reader of the rules of a profile in a release, over a catalogue and its history. */
export function lektaRulesFrom(catalog: LektaCatalog, past: readonly LektaPastRelease[]) {
  const current = Object.values(catalog)[0]?.lektaCommit ?? "";
  const known = new Map<string, LektaRules | null>();
  /** Null: no profile, or the release has no package for it. Throws for a release never served. */
  const rulesOf = (profileId: string | null, release: string = current): LektaRules | null => {
    if (profileId === null) return null;
    const at = past.findIndex(({ commit }) => commit === release);
    if (at < 0 && release !== current) throw new Error("unknown Lekta release");
    const now = Object.hasOwn(catalog, profileId) ? (catalog[profileId] ?? null) : null;
    if (at < 0) return now;
    const key = `${release} ${profileId}`;
    const read = known.get(key);
    if (read !== undefined) return read;
    let rules: LektaRules | null = now;
    for (const entry of past.slice(at).reverse())
      rules = pastRules(
        rules,
        entry,
        Object.hasOwn(entry.profiles, profileId) ? entry.profiles[profileId] : undefined,
      );
    // Only a profile some release had: a caller's word never fills the cache.
    if (rules !== null) known.set(key, rules);
    return rules;
  };
  return { current, rulesOf };
}

const SERVED = lektaRulesFrom(LEKTA_CATALOG, LEKTA_HISTORY);

/** The commit of the release in paketi/, which a submission records. */
export const LEKTA_RELEASE = SERVED.current;
/** The rules of a profile in the release in paketi/, or in an older one. */
export const lektaRulesOf = SERVED.rulesOf;
export type LektaRulesOf = typeof lektaRulesOf;
