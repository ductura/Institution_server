#!/usr/bin/env node
// SRV-LEKTA-SVI-GEN: builds one rule package per profile id from a read-only
// Lekta checkout, at ONE pinned commit.
//   node scripts/lekta-izvadak.ts --lekta <dir> --commit <sha> [--profil a,b] [--out <dir>]
//   node scripts/lekta-izvadak.ts --lekta <dir> --commit <sha> --svi   (every profile with a draft)
// Reads data/profiles/<ustanova>/drafts/*.json (entries are the source of truth;
// the `rules` aggregate is never read) and writes server/domain/lekta/paketi/<profil>.json.
// data/profiles/verified-profiles.json is read for the unit, the work types and the status of
// each profile (never for rules): its path and sha256 go into the package sources, and the
// ids of the matching title-page template and declaration (SRV-LEKTA-OSVJEZI) into the package.
// Only paths and sha256 of the drafts and of the source documents go into a
// package; document content never enters this repo. No network.
// The repo checks formatting, so run `pnpm exec prettier --write server/domain/lekta/paketi` after generating.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

type Entry = Record<string, unknown> & {
  ruleId: string;
  checkId: string;
  status?: string;
  sourceId?: string;
  sourcePage?: string | null;
  scored?: unknown;
};
type Draft = { profiles?: Record<string, Entry[]>; profileId?: string; entries?: Entry[] };
export type Pkg = Record<string, unknown> & { pravila: unknown[]; izvori: { datoteka: string }[] };
export const VERIFIED_PROFILES = "data/profiles/verified-profiles.json";
const TITLE_PAGES = "data/title-pages/templates.json";
const DECLARATIONS = "data/declarations/declarations.json";
type Link = { unitId: string; level?: string | null };
type VerifiedProfile = { id: string; unitId: string; workTypes?: string[]; status?: string };

/** The parsed file, or `[]` when this checkout has none (an older Lekta without the file). */
const readJson = (lektaDir: string, rel: string): unknown =>
  existsSync(join(lektaDir, rel)) ? JSON.parse(readFileSync(join(lektaDir, rel), "utf8")) : [];

/** Id of the entry of `list` for the unit and the profile's work types; a unit-wide (level null) entry is the fallback. */
export function linkedId(
  list: (Link & { id: string })[],
  unitId: string,
  workTypes: string[],
): string | null {
  for (const level of [...workTypes, null]) {
    const hits = list.filter((x) => x.unitId === unitId && (x.level ?? null) === level);
    if (hits.length === 1) return (hits[0] as { id: string }).id;
  }
  return null;
}

/** Every profile id that has an entry list in a draft, sorted. */
export function allProfileIds(lektaDir: string): string[] {
  const base = join(lektaDir, "data", "profiles");
  const ids = new Set<string>();
  for (const ustanova of readdirSync(base, { withFileTypes: true })) {
    if (!ustanova.isDirectory() || !existsSync(join(base, ustanova.name, "drafts"))) continue;
    for (const name of readdirSync(join(base, ustanova.name, "drafts"))) {
      if (!name.endsWith(".json")) continue;
      const draft = JSON.parse(
        readFileSync(join(base, ustanova.name, "drafts", name), "utf8"),
      ) as Draft;
      for (const id of Object.keys(draftEntries(draft))) ids.add(id);
    }
  }
  return [...ids].sort();
}

export const SAMPLE_PROFILES = ["fpz-zavrsni", "efzg-zavrsni", "fer-zavrsni"];
const TEXT = /\.(txt|html|md|json)$/;
const SOURCE_EXT = [".pdf", ".doc", ".docx", ".rar", ".html", ".txt"];

/** Hash as Lekta does it: text with CR normalised, binary files as raw bytes. */
export function sha256Of(path: string): string {
  const bytes = readFileSync(path);
  const body = TEXT.test(path) ? Buffer.from(bytes.toString("utf8").replace(/\r/g, "")) : bytes;
  return createHash("sha256").update(body).digest("hex");
}

/** `{ profileId: entries[] }` of one draft file, in either of the two Lekta shapes. */
export function draftEntries(draft: Draft): Record<string, Entry[]> {
  if (draft.profiles && typeof draft.profiles === "object") return { ...draft.profiles };
  if (typeof draft.profileId === "string" && Array.isArray(draft.entries))
    return { [draft.profileId]: draft.entries };
  throw new Error("unknown draft shape");
}

/** Path (relative to the Lekta root) of the source document named `sourceId`. */
export function findSource(lektaDir: string, sourceId: string): string {
  // The source registry names the snapshot of a source id; a file name is the fallback.
  const registryFile = join(lektaDir, "data", "sources", "source-registry.json");
  if (existsSync(registryFile)) {
    const registry = JSON.parse(readFileSync(registryFile, "utf8")) as {
      id?: string;
      snapshotPath?: string | null;
    }[];
    const snapshot = registry.find((r) => r.id === sourceId)?.snapshotPath;
    if (typeof snapshot === "string" && existsSync(join(lektaDir, snapshot))) return snapshot;
  }
  const root = join(lektaDir, "data", "sources");
  const hits: string[] = [];
  for (const dir of readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    for (const ext of SOURCE_EXT)
      if (existsSync(join(root, dir.name, sourceId + ext)))
        hits.push(`data/sources/${dir.name}/${sourceId}${ext}`);
  }
  if (hits.length !== 1) throw new Error(`source ${sourceId}: ${hits.length} matches`);
  return hits[0] as string;
}

export const status = (s: unknown): "potvrdeno" | "nepotvrdeno" =>
  s === "verified" ? "potvrdeno" : "nepotvrdeno";

/** One package from the entries of `profil`, hashing files under `lektaDir`. */
export function buildPackage({
  lektaDir,
  commit,
  profil,
  draftPath,
  entries,
}: {
  lektaDir: string;
  commit: string;
  profil: string;
  draftPath: string;
  entries: Entry[];
}): Pkg {
  const sha = (rel: string) => sha256Of(join(lektaDir, rel));
  const verifiedList = readJson(lektaDir, VERIFIED_PROFILES) as VerifiedProfile[];
  const verifiedEntry = verifiedList.find((v) => v.id === profil);
  const izvori: { datoteka: string; sha256: string; sourceId?: string }[] = [
    { datoteka: draftPath, sha256: sha(draftPath) },
  ];
  if (verifiedEntry) izvori.push({ datoteka: VERIFIED_PROFILES, sha256: sha(VERIFIED_PROFILES) });
  const bySource = new Map<string, string>();
  const pravila = entries.map((e) => {
    let izvor: { datoteka: string; lokator: string } = { datoteka: draftPath, lokator: e.checkId };
    if (e.sourceId) {
      if (!bySource.has(e.sourceId)) {
        const datoteka = findSource(lektaDir, e.sourceId);
        bySource.set(e.sourceId, datoteka);
        izvori.push({ datoteka, sha256: sha(datoteka), sourceId: e.sourceId });
      }
      izvor = { datoteka: bySource.get(e.sourceId) as string, lokator: e.sourcePage ?? e.checkId };
    }
    const rule = {
      id: e.ruleId,
      podrucje: e.category,
      opis: e.label,
      vrijednost: e.value,
      status: status(e.status),
      izvor,
      ruleId: e.ruleId,
      checkId: e.checkId,
      label: e.label,
      category: e.category,
      modality: e.modality,
      quote: e.quote ?? undefined,
      sourceId: e.sourceId ?? undefined,
      sourcePage: e.sourceId ? (e.sourcePage ?? null) : undefined,
      scored: typeof e.scored === "boolean" ? e.scored : undefined,
    };
    return JSON.parse(JSON.stringify(rule)); // drops undefined, keeps null
  });
  const types = verifiedEntry?.workTypes ?? [];
  const templates = readJson(lektaDir, TITLE_PAGES) as (Link & { id: string })[];
  const declarations = readJson(lektaDir, DECLARATIONS) as (Link & { id: string })[];
  return {
    packageVersion: "1.0.0",
    lektaCommit: commit.slice(0, 12),
    jezik: "hr",
    fakultet: draftPath.split("/")[2],
    profil,
    ...(verifiedEntry
      ? {
          statusProfila: verifiedEntry.status === "verified" ? "potvrdeno" : "nepotvrdeno",
          naslovnicaId: linkedId(templates, verifiedEntry.unitId, types),
          izjavaId: linkedId(declarations, verifiedEntry.unitId, types),
        }
      : {}),
    izvori,
    pravila,
  };
}

/** Finds `profil` in the drafts of its institution; returns the package. */
export function buildForProfile(lektaDir: string, commit: string, profil: string): Pkg {
  const base = join(lektaDir, "data", "profiles");
  for (const ustanova of readdirSync(base, { withFileTypes: true })) {
    if (!ustanova.isDirectory() || !existsSync(join(base, ustanova.name, "drafts"))) continue;
    for (const name of readdirSync(join(base, ustanova.name, "drafts")).sort()) {
      if (!name.endsWith(".json")) continue;
      const draftPath = `data/profiles/${ustanova.name}/drafts/${name}`;
      const entries = draftEntries(JSON.parse(readFileSync(join(lektaDir, draftPath), "utf8")))[
        profil
      ];
      if (entries) return buildPackage({ lektaDir, commit, profil, draftPath, entries });
    }
  }
  throw new Error(`profile ${profil} has no draft`);
}

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? (process.argv[i + 1] ?? fallback) : fallback;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const lekta = resolve(arg("lekta", ""));
  const commit = arg("commit", "");
  if (!/^[0-9a-f]{12,40}$/.test(commit)) throw new Error("--commit <sha> is required");
  const head = execFileSync("git", ["-C", lekta, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  if (!head.startsWith(commit)) throw new Error(`Lekta HEAD ${head} is not ${commit}`);
  const dirty = execFileSync("git", ["-C", lekta, "status", "--porcelain", "--", "data"], {
    encoding: "utf8",
  }).trim();
  if (dirty) throw new Error(`Lekta data/ has local changes, refusing to pin ${commit}:\n${dirty}`);
  const profiles = process.argv.includes("--svi")
    ? allProfileIds(lekta)
    : (arg("profil", "") || SAMPLE_PROFILES.join(",")).split(",");
  const out = resolve(
    arg("out", join(dirname(fileURLToPath(import.meta.url)), "..", "server/domain/lekta/paketi")),
  );
  mkdirSync(out, { recursive: true });
  const skipped: string[] = [];
  for (const profil of profiles) {
    let pkg: Pkg;
    try {
      pkg = buildForProfile(lekta, commit, profil);
    } catch (error) {
      // A cited source without a file in Lekta: the profile gets no package, never a guessed one.
      if (!process.argv.includes("--svi")) throw error;
      skipped.push(`${profil} (${(error as Error).message})`);
      continue;
    }
    writeFileSync(join(out, `${profil}.json`), `${JSON.stringify(pkg, null, 2)}\n`);
    console.log(`${profil}: ${pkg.pravila.length} rules, ${pkg.izvori.length} sources`);
  }
  if (skipped.length) console.log(`no package (${skipped.length}):\n  ${skipped.join("\n  ")}`);
}
