// LEKTA-PRAVILA-PRI-PREDAJI (DAN-1671): what a new Lekta release changes, as an entry of
// server/domain/lekta/history.json. scripts/lekta-izdanje.ts (DAN-1634) writes the entry in the
// same step in which it replaces paketi/, so a submitted work can still be read by the rules of
// its own release and the repository grows only by the rules that changed.
import { createHash } from "node:crypto";

import type {
  LektaCatalog,
  LektaPackage,
  LektaPastProfile,
  LektaPastRelease,
  LektaRules,
} from "../server/domain/lekta/index.ts";
import { pastRules, withPastDocuments } from "../server/domain/lekta/index.ts";

/** The value with the fields of every object in one order, so equal rules are equal text. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, item]) => [key, sorted(item)]),
  );
}
const same = (a: unknown, b: unknown): boolean =>
  JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));

const kept = (rules: LektaRules | null) =>
  rules === null ? null : [rules.pravila, rules.naslovnicaId ?? null, rules.izjavaId ?? null];

/** SHA-256 of the rules of all profiles, whatever the order of the profiles or of the fields. */
export function rulesFingerprint(profiles: Readonly<Record<string, LektaRules | null>>): string {
  const list = Object.entries(profiles)
    .filter(([, rules]) => rules !== null)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([id, rules]) => [id, sorted(kept(rules))]);
  return createHash("sha256").update(JSON.stringify(list)).digest("hex");
}

/** `before` as a difference from `after`; undefined when their rules are the same. */
function pastProfile(
  before: LektaPackage | undefined,
  after: LektaPackage | undefined,
): LektaPastProfile | undefined {
  if (before === undefined) return after === undefined ? undefined : null;
  if (after !== undefined && same(kept(before), kept(after))) return undefined;
  const was = new Map(before.pravila.map((rule) => [rule.id, rule]));
  const is = new Map((after?.pravila ?? []).map((rule) => [rule.id, rule]));
  const added = [...is.keys()].filter((id) => !was.has(id));
  const old = before.pravila.filter((rule) => !same(rule, is.get(rule.id)));
  const past: LektaPastProfile = {
    ...(added.length === 0 ? {} : { added }),
    ...(old.length === 0 ? {} : { old }),
    ...(["naslovnicaId", "izjavaId"] as const).reduce(
      (links, key) =>
        (before[key] ?? null) === (after?.[key] ?? null)
          ? links
          : { ...links, [key]: before[key] ?? null },
      {},
    ),
  };
  const read = pastRules(after ?? null, before, past)?.pravila.map((rule) => rule.id);
  const order = before.pravila.map((rule) => rule.id);
  return same(read, order) ? past : { ...past, order };
}

/**
 * The documents whose path differs only in its ending (the same document kept as text): the new path,
 * then the old one. A path that stood for several documents, or for itself, is left to the rules.
 */
function movedDocuments(before: LektaCatalog, after: LektaCatalog): Record<string, string> {
  const stem = (path: string) => path.replace(/\.[a-z0-9]+$/i, "");
  const was = new Map<string, Set<string>>();
  for (const [id, pkg] of Object.entries(after)) {
    const old = new Map((before[id]?.pravila ?? []).map((rule) => [rule.id, rule.izvor.datoteka]));
    for (const { id: rule, izvor } of pkg.pravila) {
      const path = old.get(rule);
      if (path !== undefined)
        was.set(izvor.datoteka, (was.get(izvor.datoteka) ?? new Set()).add(path));
    }
  }
  return Object.fromEntries(
    [...was]
      .flatMap(([path, paths]) => {
        const [only] = paths;
        const moved = paths.size === 1 && only !== undefined && only !== path;
        return moved && stem(only) === stem(path) ? [[path, only] as const] : [];
      })
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

/** The entry of the release `before`, replaced by `after`. Throws if it would not give it back. */
export function pastRelease(before: LektaCatalog, after: LektaCatalog): LektaPastRelease {
  const [was, is] = [Object.values(before)[0], Object.values(after)[0]];
  if (was === undefined || is === undefined) throw new Error("Lekta history: an empty release");
  const { lektaCommit: commit, packageVersion } = was;
  if (commit === is.lektaCommit) throw new Error("Lekta history: the same release");
  const ids = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const moved = movedDocuments(before, after);
  const documents = Object.keys(moved).length === 0 ? undefined : moved;
  const profiles: Record<string, LektaPastProfile> = {};
  for (const id of ids) {
    const next = after[id];
    const past = pastProfile(before[id], next && withPastDocuments(next, documents));
    if (past !== undefined) profiles[id] = past;
  }
  const sha256 = rulesFingerprint(before);
  const read = ids.map((id) => [
    id,
    pastRules(after[id] ?? null, { packageVersion, ...(documents && { documents }) }, profiles[id]),
  ]);
  if (rulesFingerprint(Object.fromEntries(read) as Record<string, LektaRules | null>) !== sha256)
    throw new Error("Lekta history: the entry does not give the release back");
  return {
    commit,
    packageVersion,
    next: is.lektaCommit,
    sha256,
    ...(documents && { documents }),
    profiles,
  };
}
