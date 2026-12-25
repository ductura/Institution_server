import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DOCS_ONLY_PATHS } from "./docs-allowlist.ts";

// CI-BRZ-SRV-DB-OPSEG: nodb runs every leg of checks but not the database job.
// CI-ISTI-SADRZAJ: tested is a push to main whose tree its pull request already
// passed on (tested.ts); classifyDiff never gives it.
export type Profile = "docs" | "nodb" | "tested" | "full";
export type Job = "checks" | "database";

const JOBS: Readonly<Record<Profile, readonly Job[]>> = Object.freeze({
  docs: Object.freeze(["checks"] as const),
  nodb: Object.freeze(["checks"] as const),
  tested: Object.freeze(["checks"] as const),
  full: Object.freeze(["checks", "database"] as const),
});

/** The CI jobs a profile needs; `checks` always runs. */
export function jobsFor(profile: Profile): Job[] {
  return [...JOBS[profile]];
}

// DOCS-CI-BRZO: a document is ordinary only when its exact path is on
// DOCS_ONLY_PATHS (docs-allowlist.ts). No pattern: case variants, backslashes,
// `.`/`..`, whitespace, controls, a README or a new document never qualify.

/** True when a changed path is on the exact list of documents nothing else reads. */
export function isOrdinaryDoc(path: unknown): boolean {
  return typeof path === "string" && DOCS_ONLY_PATHS.has(path);
}

// CI-BRZ-SRV-DB-OPSEG: the database job loads only its own test files
// (tests/db, *.pg.integration.test.ts), pgTAP, db/, scripts and the server
// build, and through them nearly all of server/ (the pg integration tests
// import the routes, VS-1 builds server.ts). So server code is never nodb.
// What it never loads is another test file: nothing imports a *.test.ts
// (scope.test.ts checks every tracked file). A test file is database-free
// unless it is a database test itself or lives where the database job reads.
const DATABASE_TEST_SUFFIX = ".pg.integration.test.ts";
const DATABASE_AREAS = Object.freeze([
  "db/",
  "server/database/",
  "tests/db/",
  "test-support/",
  "scripts/ci/",
  "scripts/db/",
  "scripts/stack/",
  "scripts/operations/",
  "packages/test-fakes/",
]);
// Plain segments only: no `.`/`..`, hidden directory (.github), empty segment,
// backslash, space or control character.
const PLAIN_PATH = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;

/** True when a changed path is a test file the database job never loads. */
export function isDatabaseFreeTest(path: unknown): boolean {
  if (typeof path !== "string" || !PLAIN_PATH.test(path) || !path.endsWith(".test.ts")) {
    return false;
  }
  // Case-blind on purpose: a near miss of a database path is never nodb.
  const lower = path.toLowerCase();
  return !lower.endsWith(DATABASE_TEST_SUFFIX) && !DATABASE_AREAS.some((a) => lower.startsWith(a));
}

// A regular file added, modified or deleted; anything else (mode change,
// symlink, submodule, type change, copy, rename, unmerged) needs the full profile.
const HEADER = /^:(\d{6}) (\d{6}) [a-f0-9]{40} [a-f0-9]{40} ([A-Z])(\d*)$/;
const REGULAR = new Map([
  ["A", "000000 100644"],
  ["D", "100644 000000"],
  ["M", "100644 100644"],
]);

/**
 * Classifies `git diff --raw -z --abbrev=40 --no-renames` output: docs when
 * every record is an ordinary document, nodb when every record is an ordinary
 * document or a database-free test file, otherwise full; an empty diff is full.
 * A malformed record throws, so it can never produce `docs` or `nodb`.
 */
export function classifyDiff(raw: string): Profile {
  if (raw === "") return "full";
  const fields = raw.split("\0");
  if (fields.pop() !== "" || fields.length % 2 !== 0) throw new Error("Incomplete git diff");
  let docs = true;
  let nodb = true;
  for (let i = 0; i < fields.length; i += 2) {
    const header = HEADER.exec(fields[i] ?? "");
    const path = fields[i + 1];
    if (!header || !path) throw new Error("Invalid git diff record");
    const [, before, after, status, score] = header;
    const regular = score === "" && REGULAR.get(status ?? "") === `${before} ${after}`;
    if (!regular || !isOrdinaryDoc(path)) docs = false;
    if (!regular || !(isOrdinaryDoc(path) || isDatabaseFreeTest(path))) nodb = false;
  }
  return docs ? "docs" : nodb ? "nodb" : "full";
}

export type ScopeInput = {
  eventName: string | undefined;
  baseRef: string | undefined;
  headRef?: string | undefined;
  baseSha: string | undefined;
  headSha: string | undefined;
  cwd?: string;
};

const FULL_SHA = /^[a-f0-9]{40}$/;

// CI-BRZINA: the protected branches a pull request may target and still be
// docs: main and the migration base the work currently merges into.
export const DOCS_BASES: ReadonlySet<string> = new Set(["main", "migracija/kopija-ductus-backend"]);

// CI-BRZ-SRV-DB-OPSEG: only a pull request into main may skip the database job
// for test files; a train (vlak/*) is always full, so main gets it before merge.
export const NODB_BASE = "main";
const TRAIN = "vlak/";

/**
 * The profile of one CI run. Only a pull request into a DOCS_BASES branch can be docs,
 * and only one into main from a known non-train branch can be nodb; pushes,
 * trains and stacked pull requests run everything. Immutable commits are
 * compared, never the live file list of a moving pull request.
 */
export function ciProfile(input: ScopeInput): Profile {
  if (input.eventName !== "pull_request" || !DOCS_BASES.has(input.baseRef ?? "")) return "full";
  if (input.headRef?.startsWith(TRAIN)) return "full";
  const { baseSha, headSha } = input;
  if (!baseSha || !headSha || !FULL_SHA.test(baseSha) || !FULL_SHA.test(headSha)) {
    throw new Error("CI scope needs full commit SHAs");
  }
  const raw = execFileSync(
    "git",
    [
      "--no-replace-objects",
      "diff",
      "--raw",
      "-z",
      "--abbrev=40",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
      "--no-relative",
      baseSha,
      headSha,
      "--",
    ],
    {
      cwd: input.cwd,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const profile = classifyDiff(raw);
  if (profile === "nodb" && (input.baseRef !== NODB_BASE || !input.headRef)) return "full";
  return profile;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const profile = ciProfile({
    eventName: process.env["EVENT_NAME"],
    baseRef: process.env["PR_BASE_REF"],
    headRef: process.env["PR_HEAD_REF"],
    baseSha: process.env["PR_BASE"],
    headSha: process.env["PR_HEAD"],
  });
  process.stdout.write(`profile=${profile}\n`);
}
