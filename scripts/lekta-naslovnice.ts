#!/usr/bin/env node
// SRV-LEKTA-SVI-4: one title-page (naslovnica) description per template of the
// institutions (default: unit id a..z; --od/--do narrow it), from a read-only Lekta checkout at
// ONE pinned commit.
//   node scripts/lekta-naslovnice.ts --lekta <dir> --commit <sha> [--od a] [--do z] [--out <dir>]
// Reads data/title-pages/templates.json and writes
// server/domain/lekta/paketi/naslovnice/<template id>.json. Only the field
// descriptions (role, typography, order) go in; document text, quotes and notes
// never do. Sources are paths and sha256 only. No network.
// The repo checks formatting: run `pnpm exec prettier --write server/domain/lekta/paketi` afterwards.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { findSource, sha256Of } from "./lekta-izvadak.ts";

export const TEMPLATES_FILE = "data/title-pages/templates.json";
const ELEMENT_KEYS = [
  "role",
  "required",
  "elementProvenance",
  "group",
  "align",
  "font",
  "sizePt",
  "bold",
  "uppercase",
  "label",
  "fixedText",
  "confidence",
] as const;
const LEVEL = { final: "zavrsni", graduate: "diplomski", doctoral: "doktorski" } as const;

type Json = Record<string, unknown>;
export type Template = Json & { id: string; unitId: string; provenance: Json; elements: Json[] };
type Izvor = { datoteka: string; sha256: string; sourceId?: string };
export type Naslovnica = Json & { id: string; polja: Json[]; izvori: Izvor[] };

export const readTemplates = (lektaDir: string): Template[] =>
  JSON.parse(readFileSync(join(lektaDir, TEMPLATES_FILE), "utf8")) as Template[];

/** Templates whose unit id starts with a letter in [from, to]. */
export const inRange = (t: Template[], from: string, to: string): Template[] =>
  t.filter((x) => x.unitId.charAt(0) >= from && x.unitId.charAt(0) <= to);

export function buildNaslovnica(lektaDir: string, commit: string, t: Template): Naslovnica {
  const izvori: Izvor[] = [
    { datoteka: TEMPLATES_FILE, sha256: sha256Of(join(lektaDir, TEMPLATES_FILE)) },
  ];
  const unresolved: string[] = [];
  const ids = Array.isArray(t.provenance.sourceIds) ? (t.provenance.sourceIds as string[]) : [];
  for (const sourceId of ids) {
    try {
      const datoteka = findSource(lektaDir, sourceId);
      izvori.push({ datoteka, sha256: sha256Of(join(lektaDir, datoteka)), sourceId });
    } catch {
      unresolved.push(sourceId);
    }
  }
  const polja = t.elements.map((e) => {
    const out: Json = {};
    for (const key of ELEMENT_KEYS) if (e[key] !== undefined) out[key] = e[key];
    return out;
  });
  const level = typeof t.level === "string" ? t.level : undefined;
  return JSON.parse(
    JSON.stringify({
      packageVersion: "1.0.0",
      lektaCommit: commit.slice(0, 12),
      jezik: "hr",
      vrsta: "naslovnica",
      id: t.id,
      fakultet: t.unitId,
      razina: level,
      vrstaRada: level ? LEVEL[level as keyof typeof LEVEL] : undefined,
      naziv: t.name,
      status: t.status === "verified" ? "potvrdeno" : "nepotvrdeno",
      porijeklo: t.provenance.status,
      sourceUrl: t.provenance.sourceUrl,
      sourcePage: t.provenance.sourcePage ?? undefined,
      margineCm: t.marginsCm,
      zadaniFont: t.defaultFont,
      polja,
      izvori,
      nedostajuciIzvori: unresolved.length ? unresolved : undefined,
      lokator: t.id,
    }),
  ) as Naslovnica;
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
    arg(
      "out",
      join(dirname(fileURLToPath(import.meta.url)), "..", "server/domain/lekta/paketi/naslovnice"),
    ),
  );
  mkdirSync(out, { recursive: true });
  for (const t of inRange(readTemplates(lekta), arg("od", "a"), arg("do", "z"))) {
    const pkg = buildNaslovnica(lekta, commit, t);
    writeFileSync(join(out, `${t.id}.json`), `${JSON.stringify(pkg, null, 2)}\n`);
    console.log(`${t.id}: ${pkg.polja.length} fields`);
  }
}
