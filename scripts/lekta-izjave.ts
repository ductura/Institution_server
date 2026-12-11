#!/usr/bin/env node
// SRV-LEKTA-OSVJEZI: one declaration (izjava) description per entry of
// data/declarations/declarations.json, and one citation-style setting per verified
// file in data/tools/citation-specs/verified/, from a read-only Lekta checkout at
// ONE pinned commit.
//   node scripts/lekta-izjave.ts --lekta <dir> --commit <sha> [--out <dir>]
// Writes server/domain/lekta/paketi/izjave/<id>.json and paketi/citati/<facultyId>.json.
// A declaration carries its wording (the text the student signs; the folder is
// PUBLIC in data/classification.json) but never the extraction notes. A citation
// setting carries the template of each source type and the author format, never the
// quotes of the source document. Sources are paths and sha256 only; no source PDF is
// copied. No network. The repo checks formatting: run
// `pnpm exec prettier --write server/domain/lekta/paketi` afterwards.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { sha256Of } from "./lekta-izvadak.ts";

export const DECLARATIONS_FILE = "data/declarations/declarations.json";
export const CITATION_DIR = "data/tools/citation-specs/verified";
const LEVEL = { final: "zavrsni", graduate: "diplomski", doctoral: "doktorski" } as const;

type Json = Record<string, unknown>;
type Izvor = { datoteka: string; sha256: string };

const base = (lektaDir: string, commit: string, rel: string) => ({
  packageVersion: "1.0.0",
  lektaCommit: commit.slice(0, 12),
  jezik: "hr" as const,
  izvori: [{ datoteka: rel, sha256: sha256Of(join(lektaDir, rel)) }] as Izvor[],
});

export function buildIzjava(lektaDir: string, commit: string, d: Json): Json {
  const prov = (d.provenance ?? {}) as Json;
  const level = typeof d.level === "string" ? d.level : undefined;
  const wording = typeof d.wording === "string" && d.wording.trim() !== "" ? d.wording : undefined;
  return JSON.parse(
    JSON.stringify({
      ...base(lektaDir, commit, DECLARATIONS_FILE),
      vrsta: "izjava",
      id: d.id,
      fakultet: d.unitId,
      razina: level,
      vrstaRada: level ? LEVEL[level as keyof typeof LEVEL] : undefined,
      status: d.status === "verified" ? "potvrdeno" : "nepotvrdeno",
      porijeklo: prov.status,
      izvoriId: prov.sourceIds,
      sourcePage: prov.sourcePage ?? undefined,
      tekst: wording,
      lokator: d.id,
    }),
  ) as Json;
}

/** The setting of one verified citation spec; source quotes and notes are left out. */
export function buildCitati(lektaDir: string, commit: string, file: string, s: Json): Json {
  const rel = `${CITATION_DIR}/${file}`;
  const types = Array.isArray(s.sourceTypes) ? (s.sourceTypes as Json[]) : [];
  const inText = (s.inText ?? {}) as Json;
  return JSON.parse(
    JSON.stringify({
      ...base(lektaDir, commit, rel),
      vrsta: "citati",
      id: file.replace(/\.json$/, ""),
      fakultet: s.facultyId,
      stil: s.styleToken,
      status: s.status === "verified" ? "potvrdeno" : "nepotvrdeno",
      ishod: s.outcome,
      naziv: s.label,
      sourceId: s.sourceId,
      potvrdeno: s.verifiedAt,
      datumPristupa: s.accessDate,
      autori: s.authorFormat,
      uTekstu: inText.mode === undefined ? undefined : { nacin: inText.mode },
      numeriranje: s.numbering,
      literatura: s.bibliography,
      vrsteIzvora: types.map((t) => ({
        vrsta: t.type,
        predlozak: t.template,
        obaveznaPolja: t.requiredFields,
      })),
      lokator: rel,
    }),
  ) as Json;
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
  const out = resolve(
    arg("out", join(dirname(fileURLToPath(import.meta.url)), "..", "server/domain/lekta/paketi")),
  );
  mkdirSync(join(out, "izjave"), { recursive: true });
  mkdirSync(join(out, "citati"), { recursive: true });
  const declarations = JSON.parse(readFileSync(join(lekta, DECLARATIONS_FILE), "utf8")) as Json[];
  for (const d of declarations) {
    const pkg = buildIzjava(lekta, commit, d);
    writeFileSync(join(out, "izjave", `${String(d.id)}.json`), `${JSON.stringify(pkg, null, 2)}\n`);
  }
  console.log(`izjave: ${declarations.length}`);
  const files = readdirSync(join(lekta, CITATION_DIR))
    .filter((f) => f.endsWith(".json"))
    .sort();
  for (const file of files) {
    const spec = JSON.parse(readFileSync(join(lekta, CITATION_DIR, file), "utf8")) as Json;
    const pkg = buildCitati(lekta, commit, file, spec);
    writeFileSync(join(out, "citati", file), `${JSON.stringify(pkg, null, 2)}\n`);
  }
  console.log(`citati: ${files.length}`);
}
