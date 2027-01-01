#!/usr/bin/env node
// DAN-1634: takes the rule packages from a published Lekta release and writes them, byte for byte,
// to server/domain/lekta/paketi/. Nothing is built here: Lekta builds the packages from the tagged
// commit (its docs/deploy/PAKETI_PRAVILA.md) and Ductura only checks and stores them.
//   node scripts/lekta-izdanje.ts [--oznaka vX.Y.Z] [--izvjestaj <file.md>]   (default: the last release)
// Behind a proxy: NODE_USE_ENV_PROXY=1. No token is needed, the releases are public. Afterwards format
// catalog.ts and history.json with Prettier.
// Before anything is written: the archive's SHA-256 is the published one, the manifest names the tag's
// version and commit, the archive holds exactly the manifest's files with their SHA-256, every profile
// package parses, and the release is not older than the one here. The manifest, without the profiles
// outside Croatia, is stored beside the packages, so tests/unit/lekta/izdanje.test.ts finds any later change by hand. What the replaced
// release said is kept in history.json (scripts/lekta-povijest.ts), for the works submitted under it.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";

import { parseLektaPackage, type LektaCatalog } from "../server/domain/lekta/index.ts";
import { LEKTA_PROFILE_IDS } from "../server/domain/settings/index.ts";
import {
  CITATION_SPECS,
  citationSpecsFile,
  rewriteBoundary,
  rewriteCatalog,
} from "./lekta-katalog.ts";
import { pastRelease } from "./lekta-povijest.ts";

const REPO_API = "https://api.github.com/repos/danielrisavi77-create/Lekta";
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const LEKTA = join(ROOT, "server/domain/lekta");
const CATALOG = join(LEKTA, "catalog.ts");
const SETTINGS = join(ROOT, "server/domain/settings/lekta-profiles.ts");
// These Law course packages have no faculty profile in Lekta's index.
const COURSE_PACKAGES = new Set(["radno-socijalno-pravo", "sociologija", "trgovacko-pravo"]);
// Students sign in with AAI@EduHr only, so the profiles of institutions outside Croatia, which Lekta
// files under svijet-<country>, are checked with the rest of the release but not served or stored.
const ABROAD = /^svijet-[a-z]{2}$/;
const HISTORY = join(LEKTA, "history.json");
const BOUNDARY = join(ROOT, "scripts/lint-rules/import-boundary.ts");
const FILE_NAME = /^(?:(?:naslovnice|izjave|citati)\/)?[a-z0-9]+(?:-[a-z0-9]+)*\.json$/;
const TAG = /^v\d+\.\d+\.\d+$/;
/** Unpacked size limit; the packages of 2.2.26 are about 7 MB. */
const MAX_UNPACKED = 100 * 1024 * 1024;

export type ReleaseManifest = {
  packageVersion: string;
  lektaCommit: string;
  datoteka: number;
  profila: number;
  naslovnica: number;
  izjava: number;
  citatnihStilova: number;
  datoteke: { datoteka: string; sha256: string }[];
  preskoceno: { profil: string; razlog: string }[];
  /** Written here, not by Lekta: how many profiles outside Croatia were left out of paketi/. */
  izostavljeno?: number;
};
export type ReleaseAssets = {
  tag: string;
  /** The commit the tag points to, as GitHub says. */
  commit: string;
  archive: Buffer;
  archiveSha256: string;
  manifest: string;
};
type Rule = { id: string; checkId?: string; opis: string } & Record<string, unknown>;

const sha256 = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

/**
 * The regular files of a tar archive (ustar). GNU tar writes a name over 100 bytes as a record of type L
 * before its file, and that name is read; a link, a record without its file or any other type is an error.
 */
export function readTar(tar: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const field = (block: Buffer, from: number, length: number): string =>
    (
      block
        .subarray(from, from + length)
        .toString("utf8")
        .split("\0")[0] ?? ""
    ).trim();
  let longName: string | undefined;
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const block = tar.subarray(at, at + 512);
    const prefix = field(block, 257, 6) === "ustar" ? field(block, 345, 155) : "";
    const name = longName ?? (prefix === "" ? "" : `${prefix}/`) + field(block, 0, 100);
    const size = Number.parseInt(field(block, 124, 12) || "0", 8);
    const type = field(block, 156, 1) || "0";
    if (type !== "0" && type !== "5" && (type !== "L" || longName !== undefined))
      throw new Error(`archive: ${name} has type ${type}`);
    if (!Number.isInteger(size) || at + 512 + size > tar.length)
      throw new Error(`archive: ${name} is cut short`);
    if (type === "0") {
      if (files.has(name)) throw new Error(`archive: ${name} twice`);
      files.set(name, tar.subarray(at + 512, at + 512 + size));
    }
    longName = type === "L" ? field(tar, at + 512, size) : undefined;
    if (longName === "") throw new Error("archive: an empty long name");
    at += 512 + Math.ceil(size / 512) * 512;
  }
  if (longName !== undefined) throw new Error(`archive: ${longName} has no file`);
  return files;
}

/** The files of a release by name, or an error that says what does not agree. */
export function verifyRelease(assets: ReleaseAssets): {
  manifest: ReleaseManifest;
  files: Map<string, Buffer>;
  profileIds: string[];
} {
  const published = /^([0-9a-f]{64})\s+paketi\.tar\.gz\s*$/.exec(assets.archiveSha256)?.[1];
  if (published === undefined) throw new Error("paketi.tar.gz.sha256 is not a SHA-256 line");
  if (sha256(assets.archive) !== published)
    throw new Error("paketi.tar.gz differs from its SHA-256");
  const manifest = JSON.parse(assets.manifest) as ReleaseManifest;
  if (!TAG.test(assets.tag) || manifest.packageVersion !== assets.tag.slice(1))
    throw new Error(`the manifest is of ${manifest.packageVersion}, the tag is ${assets.tag}`);
  if (!/^[0-9a-f]{40}$/.test(assets.commit) || manifest.lektaCommit !== assets.commit)
    throw new Error(
      `the manifest is of commit ${manifest.lektaCommit}, the tag of ${assets.commit}`,
    );
  const packed = readTar(gunzipSync(assets.archive, { maxOutputLength: MAX_UNPACKED }));
  const files = new Map<string, Buffer>();
  const profilesToServe = new Set(LEKTA_PROFILE_IDS);
  const abroad = new Set<string>();
  for (const { datoteka, sha256: expected } of manifest.datoteke) {
    if (!FILE_NAME.test(datoteka)) throw new Error(`manifest: file name ${datoteka}`);
    if (files.has(datoteka)) throw new Error(`manifest: ${datoteka} twice`);
    const body = packed.get(`paketi/${datoteka}`);
    if (body === undefined) throw new Error(`${datoteka} is not in the archive`);
    if (sha256(body) !== expected) throw new Error(`${datoteka} differs from the manifest`);
    const pkg = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
    if (
      pkg.packageVersion !== manifest.packageVersion ||
      pkg.lektaCommit !== manifest.lektaCommit.slice(0, 12)
    )
      throw new Error(`${datoteka} is of another release`);
    if (!datoteka.includes("/")) {
      const parsed = parseLektaPackage(pkg);
      if (!parsed.ok || parsed.value.profil !== datoteka.slice(0, -".json".length))
        throw new Error(`${datoteka} is not a valid package of its profile`);
      if (ABROAD.test(String(pkg.fakultet))) abroad.add(datoteka);
      else if (!COURSE_PACKAGES.has(parsed.value.profil)) profilesToServe.add(parsed.value.profil);
    }
    files.set(datoteka, body);
  }
  if (packed.size !== files.size)
    throw new Error("the archive has files the manifest does not name");
  const count = (folder: string) => [...files.keys()].filter((f) => f.startsWith(folder)).length;
  const folders = [count("naslovnice/"), count("izjave/"), count("citati/")] as const;
  const profiles = files.size - folders[0] - folders[1] - folders[2];
  const stated = [manifest.profila, manifest.naslovnica, manifest.izjava, manifest.citatnihStilova];
  if (
    manifest.datoteka !== files.size ||
    JSON.stringify(stated) !== JSON.stringify([profiles, ...folders]) ||
    profiles === 0
  )
    throw new Error("the manifest's counts differ from its files");
  for (const name of abroad) files.delete(name);
  const kept: ReleaseManifest = {
    ...manifest,
    datoteka: files.size,
    profila: profiles - abroad.size,
    datoteke: manifest.datoteke.filter((f) => !abroad.has(f.datoteka)),
    izostavljeno: abroad.size,
  };
  return { manifest: kept, files, profileIds: [...profilesToServe].sort() };
}

/** Throws for a release older than the current one; the same release may be taken again. */
export function assertNotOlder(current: string, next: string): void {
  const [a, b] = [current, next].map((v) => v.split(".").map(Number)) as [number[], number[]];
  const at = b.findIndex((n, i) => n !== a[i]);
  if (at >= 0 && (b[at] ?? 0) < (a[at] ?? 0))
    throw new Error(`release ${next} is older than ${current}, which is already here`);
}

/** The packages of the served profiles (LEKTA_PROFILE_IDS), read as server/domain/lekta/catalog.ts does. */
export function catalogOf(
  files: ReadonlyMap<string, Buffer>,
  served: readonly string[],
): LektaCatalog {
  return Object.fromEntries(
    [...files]
      .filter(([name]) => served.includes(name.slice(0, -".json".length)))
      .map(([name, body]) => {
        const parsed = parseLektaPackage(JSON.parse(body.toString("utf8")));
        if (!parsed.ok) throw new Error(`${name} is not a valid package`);
        return [name.slice(0, -".json".length), parsed.value];
      }),
  );
}

const show = (value: unknown): string => {
  const text = (JSON.stringify(value) ?? "nema").replaceAll("|", "\\|");
  return text.length > 120 ? `${text.slice(0, 119)}…` : text;
};
const STATUS_NAME: Record<string, string> = { potvrdeno: "potvrđeno", nepotvrdeno: "nepotvrđeno" };

/** What changed in the rules, by faculty (Markdown, Croatian): the text of the pull request. */
export function ruleReport(
  before: ReadonlyMap<string, Buffer>,
  after: ReadonlyMap<string, Buffer>,
): string {
  type Profile = { fakultet: string; rules: Map<string, Rule> };
  const read = (files: ReadonlyMap<string, Buffer>, name: string): Profile | undefined => {
    const body = files.get(name);
    if (body === undefined) return undefined;
    const pkg = JSON.parse(body.toString("utf8")) as { fakultet: string; pravila: Rule[] };
    return { fakultet: pkg.fakultet, rules: new Map(pkg.pravila.map((r) => [r.id, r])) };
  };
  const faculties = new Map<string, Map<string, string[]>>();
  const names = [...new Set([...before.keys(), ...after.keys()])].filter((n) => !n.includes("/"));
  for (const name of names.sort()) {
    const [old, now] = [read(before, name), read(after, name)];
    const profile = name.slice(0, -".json".length);
    const lines = faculties.get((now ?? old)?.fakultet ?? "") ?? new Map<string, string[]>();
    const add = (line: string) => lines.set(line, [...(lines.get(line) ?? []), profile]);
    if (old === undefined) add("novi profil");
    if (now === undefined) add("profil uklonjen");
    for (const id of new Set([...(old?.rules.keys() ?? []), ...(now?.rules.keys() ?? [])])) {
      const [a, b] = [old?.rules.get(id), now?.rules.get(id)];
      const label = (b ?? a)?.opis ?? id;
      if (a === undefined) {
        if (old !== undefined)
          add(`+ ${label}${b?.status === "potvrdeno" ? "" : " (nepotvrđeno)"}`);
      } else if (b === undefined) {
        if (now !== undefined) add(`uklonjeno: ${label}`);
      } else {
        if (JSON.stringify(a.vrijednost) !== JSON.stringify(b.vrijednost))
          add(`**vrijednost**: ${label}: ${show(a.vrijednost)} → ${show(b.vrijednost)}`);
        if (a.status !== b.status)
          add(
            `**status**: ${label}: ${STATUS_NAME[String(a.status)]} → ${STATUS_NAME[String(b.status)]}`,
          );
      }
    }
    if (lines.size > 0) faculties.set((now ?? old)?.fakultet ?? "", lines);
  }
  if (faculties.size === 0) return "Nijedno pravilo nije promijenjeno.\n";
  return [...faculties]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([faculty, lines]) => {
      // The lines of the same profiles stand together, so a list of profiles is written once.
      const groups = new Map<string, string[]>();
      for (const [line, profiles] of lines) {
        const key = profiles.join(", ");
        groups.set(key, [...(groups.get(key) ?? []), line]);
      }
      const list = [...groups].map(([profiles, group]) => `- ${profiles}: ${group.join("; ")}`);
      return `### ${faculty}\n\n${list.join("\n")}\n`;
    })
    .join("\n");
}

async function download(tag: string | undefined): Promise<ReleaseAssets> {
  // The release is public; a token only lifts GitHub's limit on requests from a shared address (CI).
  const token = process.env["GITHUB_TOKEN"];
  const get = async (url: string, accept: string): Promise<Response> => {
    const headers = {
      accept,
      "user-agent": "ductura-lekta-izdanje",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    };
    const answer = await fetch(url, { headers });
    if (!answer.ok) throw new Error(`${url}: ${answer.status}`);
    return answer;
  };
  const json = async (path: string) => (await get(`${REPO_API}${path}`, "application/json")).json();
  const release = (await json(
    tag === undefined ? "/releases/latest" : `/releases/tags/${tag}`,
  )) as Record<"tag_name", string> & { assets: { name: string; url: string }[] };
  const releaseTag = release["tag_name"];
  if (!TAG.test(releaseTag)) throw new Error(`release tag ${releaseTag}`);
  const commit = (await json(`/commits/${releaseTag}`)) as { sha: string };
  const asset = async (name: string): Promise<Buffer> => {
    const found = release.assets.find((a) => a.name === name);
    if (found === undefined) throw new Error(`release ${releaseTag} has no ${name}`);
    return Buffer.from(await (await get(found.url, "application/octet-stream")).arrayBuffer());
  };
  const [archive, line, manifest] = await Promise.all(
    ["paketi.tar.gz", "paketi.tar.gz.sha256", "manifest.json"].map(asset),
  );
  if (!archive || !line || !manifest) throw new Error("release assets");
  return {
    tag: releaseTag,
    commit: commit.sha,
    archive,
    archiveSha256: line.toString("utf8"),
    manifest: manifest.toString("utf8"),
  };
}

function option(name: string): string | undefined {
  const at = process.argv.indexOf(`--${name}`);
  return at > 0 ? process.argv[at + 1] : undefined;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const assets = await download(option("oznaka"));
  const { manifest, files, profileIds } = verifyRelease(assets);
  const here = JSON.parse(readFileSync(join(LEKTA, "izdanje.json"), "utf8")) as ReleaseManifest;
  assertNotOlder(here.packageVersion, manifest.packageVersion);
  const before = new Map(
    here.datoteke.map((f) => [f.datoteka, readFileSync(join(LEKTA, "paketi", f.datoteka))]),
  );
  const settings = readFileSync(SETTINGS, "utf8");
  const newline = settings.includes("\r\n") ? "\r\n" : "\n";
  const current = LEKTA_PROFILE_IDS.join(newline);
  if (!settings.includes(current)) throw new Error("LEKTA_PROFILE_IDS list not found");
  // Made before anything is written, since it throws for an entry that would lose a rule. The same
  // release taken again replaces nothing.
  const replaced = here.lektaCommit !== manifest.lektaCommit;
  const past = replaced
    ? [pastRelease(catalogOf(before, LEKTA_PROFILE_IDS), catalogOf(files, profileIds))]
    : [];
  for (const name of before.keys()) if (!files.has(name)) rmSync(join(LEKTA, "paketi", name));
  for (const [name, body] of files) {
    mkdirSync(dirname(join(LEKTA, "paketi", name)), { recursive: true });
    writeFileSync(join(LEKTA, "paketi", name), body);
  }
  writeFileSync(join(LEKTA, "izdanje.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  const history = JSON.parse(readFileSync(HISTORY, "utf8")) as unknown[];
  writeFileSync(HISTORY, `${JSON.stringify([...history, ...past], null, 2)}\n`);
  const ids = [...files.keys()].filter((f) => !f.includes("/")).map((f) => f.slice(0, -5));
  writeFileSync(SETTINGS, settings.replace(current, profileIds.join(newline)));
  writeFileSync(CATALOG, rewriteCatalog(readFileSync(CATALOG, "utf8"), ids.sort()));
  writeFileSync(BOUNDARY, rewriteBoundary(readFileSync(BOUNDARY, "utf8"), ids));
  writeFileSync(CITATION_SPECS, citationSpecsFile());
  const report = option("izvjestaj");
  if (report !== undefined) writeFileSync(report, ruleReport(before, files));
  console.log(
    `Lekta ${here.packageVersion} -> ${manifest.packageVersion} (${manifest.lektaCommit}): ` +
      `${manifest.profila} profiles, ${files.size} files, ${manifest.preskoceno.length} skipped by Lekta, ` +
      `${manifest.izostavljeno ?? 0} outside Croatia left out`,
  );
  const added = profileIds.filter((id) => !LEKTA_PROFILE_IDS.includes(id));
  if (added.length > 0)
    console.log(
      `Added faculty profiles: ${added.join(", ")}. Check institution.rules_profile and regenerate the settings catalogue contract.`,
    );
}
