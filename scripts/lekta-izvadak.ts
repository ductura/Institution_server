#!/usr/bin/env node
// SRV-LEKTA-SVI-GEN: builds one rule package per profile id from a read-only
// Lekta checkout, at ONE pinned commit.
//   node scripts/lekta-izvadak.ts --lekta <dir> --commit <sha> [--profil a,b] [--out <dir>]
// Reads data/profiles/<ustanova>/drafts/*.json (entries are the source of truth;
// the `rules` aggregate is never read) and writes server/domain/lekta/paketi/<profil>.json.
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
  const izvori: { datoteka: string; sha256: string; sourceId?: string }[] = [
    { datoteka: draftPath, sha256: sha(draftPath) },
  ];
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
  return {
    packageVersion: "1.0.0",
    lektaCommit: commit.slice(0, 12),
    jezik: "hr",
    fakultet: draftPath.split("/")[2],
    profil,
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
  const profiles = (arg("profil", "") || SAMPLE_PROFILES.join(",")).split(",");
  const out = resolve(
    arg("out", join(dirname(fileURLToPath(import.meta.url)), "..", "server/domain/lekta/paketi")),
  );
  mkdirSync(out, { recursive: true });
  for (const profil of profiles) {
    const pkg = buildForProfile(lekta, commit, profil);
    writeFileSync(join(out, `${profil}.json`), `${JSON.stringify(pkg, null, 2)}\n`);
    console.log(`${profil}: ${pkg.pravila.length} rules, ${pkg.izvori.length} sources`);
  }
}
