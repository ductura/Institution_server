// SRV-SQUAWK-CI (Ductus#2063; ported from Ductus scripts/engineering/
// squawk-migrations.mjs, DAN-319): Squawk lints the forward SQL of every
// migration that is new or changed against the accepted base commit, in every
// database of scripts/db/databases.ts. Only the `-- migrate:up` part is
// linted: dbmate runs `-- migrate:down` only on rollback. pgTAP stays the proof
// of grants and RLS; this lint only flags locking and unsafe DDL.
//
//   node scripts/db/squawk-migrations.ts --squawk BIN --base SHA
//   node scripts/db/squawk-migrations.ts --squawk BIN --no-base
//
// This file is the one configuration: the pin (version and SHA-256 per
// platform), the PostgreSQL version and the rule exceptions. CI runs it on
// linux x64; a local hook runs the same file with the windows x64 binary. BIN is
// checked against the pinned SHA-256 before every run of it; two fixtures prove
// each run that the binary flags a bad migration and passes a good one. The
// release has no signature or checksum file: each pin was compared with the
// `digest` field of the GitHub release API when it was set.
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { POSTGRES_MAJOR } from "../ci/index.ts";
import { DATABASES } from "./databases.ts";
import { readBase, readMigrations } from "./migrations-ledger.ts";

export type SquawkAsset = { readonly asset: string; readonly sha256: string };

export const SQUAWK = Object.freeze({
  version: "2.70.0",
  // `${process.platform}-${process.arch}` -> the release asset and its SHA-256.
  assets: Object.freeze({
    "linux-x64": Object.freeze({
      asset: "squawk-linux-x64",
      sha256: "836ba2ab0c0ec30ae02c9f2cec065b341ff853765ceaa3965c22109c2f53eb1c",
    }),
    "win32-x64": Object.freeze({
      asset: "squawk-windows-x64.exe",
      sha256: "a076936531b5fa26b95cdcebe33ecaa3fa8e764dc000a607a06fc6da5d2098bd",
    }),
  }) as Readonly<Record<string, SquawkAsset>>,
});
// The PostgreSQL CI and the stacks run (scripts/ci/postgres.ts).
export const PG_VERSION = `${POSTGRES_MAJOR}.0`;
// The exceptions, rule -> reason, in one place. EXCLUDED_RULES are off for
// every migration. INLINE_RULES may be switched off for one statement with a
// line `-- squawk-ignore <rule>[, <rule>]` that the reviewer sees in the
// migration; any other squawk-ignore form or rule is refused. Squawk 2.70.0
// applies the line to the next line only, so for a statement over several
// lines it goes right before the line Squawk flags (e.g. a column).
export const EXCLUDED_RULES: Readonly<Record<string, string>> = Object.freeze({
  "require-lock-timeout":
    "no migration sets lock_timeout; requiring SET LOCAL in each is an open Backend decision (SRV-SQUAWK-CI PR)",
  "require-statement-timeout":
    "no migration sets statement_timeout; the same open Backend decision as require-lock-timeout",
  "prefer-bigint-over-int":
    "not a locking rule; int columns here are bounded counters and versions with CHECK limits",
  "prefer-bigint-over-smallint":
    "not a locking rule; smallint columns here are small bounded codes with CHECK limits",
});
const IN_ONE_TRANSACTION =
  "dbmate runs the migration in one transaction, so the lock is unavoidable; acknowledge it per statement";
const DELIBERATE_DROP = "a deliberate drop or replacement, acknowledged per statement";
const GENERATED_PGBOSS =
  "pg-boss's generated schema (pgboss.job.singleton_on), kept byte-exact; acknowledge it on the line before that column";
export const INLINE_RULES: Readonly<Record<string, string>> = Object.freeze({
  "adding-foreign-key-constraint": IN_ONE_TRANSACTION,
  "constraint-missing-not-valid": IN_ONE_TRANSACTION,
  "disallowed-unique-constraint": IN_ONE_TRANSACTION,
  "require-concurrent-index-creation": IN_ONE_TRANSACTION,
  "require-concurrent-index-deletion": IN_ONE_TRANSACTION,
  "adding-not-nullable-field": IN_ONE_TRANSACTION,
  "ban-drop-constraint": DELIBERATE_DROP,
  "ban-drop-function": DELIBERATE_DROP,
  "ban-drop-not-null": DELIBERATE_DROP,
  "ban-drop-column": DELIBERATE_DROP,
  "prefer-timestamp-tz": GENERATED_PGBOSS,
});
const IGNORE_LINE = /^\s*-- squawk-ignore ([a-z-]+(?:, [a-z-]+)*)$/;
// dbmate v2.36.0 migrationFileRegexp (pkg/dbmate/db.go): the files it applies.
export const MIGRATION_NAME = /^(\d+).*\.sql$/;
export const FIXTURES = Object.freeze({
  good: "scripts/db/squawk-fixtures/good.sql",
  bad: "scripts/db/squawk-fixtures/bad.sql",
  badRule: "adding-required-field",
});

const UP = "-- migrate:up";
const DOWN = "-- migrate:down";
// Every directive dbmate v2.36.0 can match (upRegExp, downRegExp in
// pkg/dbmate/migration.go) contains this, in any case, spacing or position.
const DIRECTIVE_LIKE = /--\s*migrate:/gi;

/** What a failing migration's author can do, printed once after the failures. */
export const HINT = [
  "A rule in INLINE_RULES is acknowledged for one statement by a line right before the",
  'line Squawk flags: "-- squawk-ignore <rule>[, <rule>]". Those rules are:',
  ...Object.keys(INLINE_RULES).map((rule) => `  ${rule}`),
  "Any other rule needs the migration changed (or a reviewed change of the lists in",
  "scripts/db/squawk-migrations.ts).",
].join("\n");

/** The pinned asset of this platform; any other platform is an error. */
export function pinFor(
  platform: string = process.platform,
  arch: string = process.arch,
): SquawkAsset {
  const pin = Object.hasOwn(SQUAWK.assets, `${platform}-${arch}`)
    ? SQUAWK.assets[`${platform}-${arch}`]
    : undefined;
  if (!pin) {
    throw new Error(
      `squawk ${SQUAWK.version} is pinned for ${Object.keys(SQUAWK.assets).join(", ")}, not ${platform}-${arch}`,
    );
  }
  return pin;
}

/**
 * The SQL dbmate runs on `up`: the text before `-- migrate:down`. Throws for
 * any shape where that could differ from dbmate's own parse: a directive in
 * another spelling, case or place (also inside a $$ body or a string), more
 * than one up or down, down before up, options such as `transaction:false`,
 * a statement before up, or any mention of "squawk" other than a listed
 * `-- squawk-ignore` line (Squawk reads comment directives such as
 * squawk-ignore-file and squawk-disable-assume-in-transaction). The header
 * before up is returned as empty lines: dbmate does not run it.
 */
export function upSection(text: string): string {
  const lines = text.split("\n").map((line) => line.replace(/\r$/, ""));
  const up = lines.flatMap((line, index) => (line === UP ? [index] : []));
  const down = lines.flatMap((line, index) => (line === DOWN ? [index] : []));
  if (up.length !== 1) throw new Error(`needs exactly one line "${UP}", found ${up.length}`);
  if (down.length !== 1) throw new Error(`needs exactly one line "${DOWN}", found ${down.length}`);
  const [upAt, downAt] = [up[0] as number, down[0] as number];
  if (downAt < upAt) throw new Error(`"${DOWN}" comes before "${UP}"`);
  const directives = text.match(DIRECTIVE_LIKE)?.length ?? 0;
  if (directives !== 2) {
    throw new Error(
      `has ${directives - 2} migrate directive(s) in another form; only "${UP}" and "${DOWN}" lines are allowed`,
    );
  }
  for (const line of lines.slice(0, upAt)) {
    if (!/^\s*$/.test(line) && !/^\s*--/.test(line)) {
      throw new Error(`has a statement before "${UP}"`);
    }
  }
  // dbmate drops the header before up; Squawk would read it, and its comments
  // end at a bare CR, so a header could open a block comment that hides SQL
  // dbmate runs. Blank lines keep the file's line numbers.
  const forward = [...lines.slice(0, upAt).fill(""), ...lines.slice(upAt, downAt)];
  const mentions = forward.join("\n").match(/squawk/gi)?.length ?? 0;
  const ignores = forward
    .map((line) => IGNORE_LINE.exec(line))
    .filter((match): match is RegExpExecArray => match !== null);
  if (mentions !== ignores.length) {
    throw new Error(
      'mentions squawk in another form (any other Squawk comment directive, e.g. squawk-disable-assume-in-transaction, changes how the linter reads the migration); only a line "-- squawk-ignore <rule>[, <rule>]" is allowed',
    );
  }
  for (const rule of ignores.flatMap((match) => (match[1] as string).split(", "))) {
    if (!Object.hasOwn(INLINE_RULES, rule)) {
      throw new Error(`ignores ${rule}, which is not in INLINE_RULES`);
    }
  }
  return forward.join("\n") + "\n";
}

/** Names of the migrations of `dir` that the base lacks or that differ from it. */
export function selectMigrations(
  migrations: Map<string, Buffer>,
  base: Map<string, Buffer>,
  dir = "db/main/migrations",
): string[] {
  const names: string[] = [];
  for (const [name, bytes] of migrations) {
    if (base.get(name)?.equals(bytes)) continue;
    if (!MIGRATION_NAME.test(name)) {
      throw new Error(`${dir}/${name} is not a file dbmate applies (^\\d+.*\\.sql$)`);
    }
    names.push(name);
  }
  return names.sort();
}

export const sha256 = (bytes: Buffer): string => createHash("sha256").update(bytes).digest("hex");

export function verifyBinary(file: string, pinned: string = pinFor().sha256): void {
  const actual = sha256(readFileSync(file));
  if (actual !== pinned) throw new Error(`${file}: SHA-256 ${actual} is not the pinned ${pinned}`);
}

/** Every option is fixed; the SQL comes on stdin, so no file name is an argument. */
export function squawkArgs(config: string, name: string): string[] {
  const args = [
    `--config=${config}`,
    `--pg-version=${PG_VERSION}`,
    "--assume-in-transaction",
    "--reporter=gcc",
  ];
  const excluded = Object.keys(EXCLUDED_RULES);
  if (excluded.length > 0) args.push(`--exclude=${excluded.join(",")}`);
  args.push(`--stdin-filepath=${name}`);
  return args;
}

export type SpawnResult = {
  status?: number | null;
  stdout?: string;
  stderr?: string;
  error?: Error;
};
export type Spawn = (
  file: string,
  args: string[],
  options: {
    cwd: string;
    env: Record<string, string>;
    input: string;
    encoding: "utf8";
    timeout: number;
    maxBuffer: number;
  },
) => SpawnResult;
export type SquawkResult = { status: number | null; output: string };

/**
 * Runs the verified binary in an empty directory, with an empty config file
 * (no .squawk.toml is discovered) and no environment (no token, no SQUAWK_*).
 */
export function runSquawk({
  binary,
  sha256: pinned = pinFor().sha256,
  name,
  sql,
  spawn = spawnSync as unknown as Spawn,
}: {
  binary: string;
  sha256?: string;
  name: string;
  sql: string;
  spawn?: Spawn;
}): SquawkResult {
  const work = mkdtempSync(path.join(tmpdir(), "squawk-"));
  try {
    const config = path.join(work, "empty.squawk.toml");
    writeFileSync(config, "");
    verifyBinary(binary, pinned);
    const result = spawn(binary, squawkArgs(config, name), {
      cwd: work,
      env: {},
      input: sql,
      encoding: "utf8",
      timeout: 60_000,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error) throw result.error;
    return {
      status: result.status ?? null,
      output: `${result.stdout ?? ""}${result.stderr ?? ""}`,
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/** The fixtures: the good one exits 0, the bad one exits 1 naming its rule. */
export function checkCanary(
  good: SquawkResult,
  bad: SquawkResult,
  badRule: string = FIXTURES.badRule,
): string[] {
  const errors: string[] = [];
  if (good.status !== 0)
    errors.push(`good fixture: exit ${good.status}, expected 0\n${good.output}`);
  if (bad.status !== 1 || !bad.output.includes(badRule)) {
    errors.push(`bad fixture: exit ${bad.status}, expected 1 naming ${badRule}\n${bad.output}`);
  }
  return errors;
}

function version(binary: string): string {
  verifyBinary(binary);
  const result = spawnSync(binary, ["--version"], { env: {}, encoding: "utf8", timeout: 60_000 });
  if (result.error) throw result.error;
  return (result.stdout ?? "").trim();
}

export function main(argv: string[]): number {
  const [flag, binary, ...rest] = argv;
  const ok =
    flag === "--squawk" &&
    binary &&
    ((rest[0] === "--base" && rest.length === 2) || (rest[0] === "--no-base" && rest.length === 1));
  if (!ok) {
    throw new Error("usage: squawk-migrations.ts --squawk <binary> (--base <sha> | --no-base)");
  }
  const bin = path.resolve(binary);
  const reported = version(bin);
  if (reported !== `squawk ${SQUAWK.version}`) {
    throw new Error(`${bin} reports "${reported}", pinned is squawk ${SQUAWK.version}`);
  }

  const fixture = (file: string): SquawkResult =>
    runSquawk({ binary: bin, name: file, sql: upSection(readFileSync(file, "utf8")) });
  const canary = checkCanary(fixture(FIXTURES.good), fixture(FIXTURES.bad));
  for (const error of canary) console.error(error);
  if (canary.length > 0) return 1;

  const sha = rest[0] === "--base" ? (rest[1] as string) : null;
  const files: string[] = [];
  for (const { migrationsDir } of DATABASES) {
    const migrations = readMigrations(migrationsDir);
    if (sha === null) continue;
    const names = selectMigrations(migrations, readBase(sha, migrationsDir), migrationsDir);
    files.push(...names.map((name) => path.posix.join(migrationsDir, name)));
  }
  if (sha === null) {
    console.log("no base commit for this event: no migration linted (each is linted on its PR)");
  } else {
    console.log(
      `base ${sha.slice(0, 12)}: ${files.length} new or changed migration(s): ${files.join(", ") || "none"}`,
    );
  }

  let failed = 0;
  for (const file of files) {
    let sql: string;
    try {
      sql = upSection(readFileSync(file, "utf8"));
    } catch (error) {
      console.error(`${file}: ${(error as Error).message}`);
      failed += 1;
      continue;
    }
    const result = runSquawk({ binary: bin, name: file, sql });
    if (result.status !== 0) {
      console.error(`${file}: squawk exit ${result.status}\n${result.output}`);
      failed += 1;
    }
  }
  console.log(
    `squawk ${SQUAWK.version}: ${files.length - failed} of ${files.length} migration(s) pass`,
  );
  if (failed > 0) console.error(HINT);
  return failed > 0 ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
