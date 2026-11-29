// `pnpm release:migrate [--database <name>]`: the release migration of one
// database (POG-MIGRACIJE, M11.2; DAN-5, DAN-298; Ductus
// docs/backend/baza-i-pogon.md §4.8 and D-91 (7); runbook docs/OPERATIONS.md
// §4 and §5). Production only goes forward, so the way back is the copy taken
// right before the migration, or a forward-fix migration. Four steps, each
// printing its outcome:
//
//   1. preflight  the pending migrations, from the ledger (migrations.sum)
//                 and the database's schema_migrations; refused when the
//                 ledger does not match the files or the database holds a
//                 version this checkout does not know
//   2. backup     a copy of the database through server/backup (POG-BACKUP)
//   3. migrate    scripts/db/migrate-locked.ts (advisory lock, dbmate up --strict)
//   4. ready      GET /api/v1/ready until 200
//
// A failure after the copy prints the exact restore command of that copy
// (`pnpm backup:restore <set> <name> --remote` with DUCTURA_RESTORE_CONFIRM,
// docs/pogon/backup.md), and never runs it: a restore of a remote database is
// the owner's decision and step. Nothing here rolls a migration back
// (`dbmate rollback`, `pnpm db:migrate:down` are local only).
//
//   DUCTURA_RELEASE_URL              postgres:// URL of the database as its owner
//                                    (member of the migrator), query only sslmode
//   DUCTURA_RELEASE_READY_URL        http(s)://…/api/v1/ready of the server
//   DUCTURA_RELEASE_READY_TIMEOUT_S  seconds to wait for 200 (default 120)
//   DUCTURA_BACKUP_DIR, DUCTURA_BACKUP_AGE_RECIPIENT, DUCTURA_PG_BIN_DIR  as `pnpm backup:create`
//
// Exit 0: migrated and ready, or nothing pending. Exit 1: a step failed.
// Exit 2: refused before anything was changed. No URL or password is printed;
// the password reaches child processes only as PGPASSWORD.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

import {
  AGE_RECIPIENT_ENV,
  BackupError,
  ageEncryptor,
  createDatabaseBackup,
  DEFAULT_RETENTION_DAYS,
  isAgeRecipient,
  MAX_RETENTION_DAYS,
  type Encryptor,
  type Launch,
} from "../../../server/backup/index.ts";
import {
  checkLedger,
  checkVersions,
  databaseNamed,
  readMigrations,
  urlMismatch,
  versionOf,
  type Database,
} from "../../db/index.ts";
import {
  BACKUP_DIR_ENV,
  PG_BIN_DIR_ENV,
  RETENTION_ENV,
  processLaunch,
  splitPassword,
} from "../backup/index.ts";
import { runPsql } from "./psql.ts";

export const RELEASE_URL_ENV = "DUCTURA_RELEASE_URL";
export const READY_URL_ENV = "DUCTURA_RELEASE_READY_URL";
export const READY_TIMEOUT_ENV = "DUCTURA_RELEASE_READY_TIMEOUT_S";
export const DEFAULT_READY_TIMEOUT_S = 120;
const MAX_READY_TIMEOUT_S = 3600;

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const MIGRATE_LOCKED = join(ROOT, "scripts/db/migrate-locked.ts");

export type PreflightProblem =
  "ledger_mismatch" | "ledger_table_missing" | "applied_unknown" | "out_of_order";

export type ReleasePlan =
  | { ok: true; pending: string[]; applied: number; head: string | undefined }
  | { ok: false; problem: PreflightProblem; details: string[] };

/**
 * The pending migrations of a database: every version of the files that the
 * ledger `applied` (schema_migrations, null when the table does not exist)
 * does not hold. Refused when the files do not match their ledger text, when
 * the database holds a version no file has (it is ahead of this checkout or
 * from another branch), or when a pending version is below an applied one
 * (dbmate --strict would refuse it halfway).
 */
export function planRelease(
  migrations: Map<string, Buffer>,
  ledgerText: string | null,
  applied: readonly string[] | null,
  database: Pick<Database, "migrationsDir" | "ledger"> = databaseNamed("main"),
): ReleasePlan {
  const ledgerErrors = [
    ...checkLedger(migrations, ledgerText, database.ledger),
    ...checkVersions(migrations, database.migrationsDir),
  ];
  if (ledgerErrors.length > 0)
    return { ok: false, problem: "ledger_mismatch", details: ledgerErrors };
  if (applied === null) return { ok: false, problem: "ledger_table_missing", details: [] };
  const versions = [...migrations.keys()]
    .map((name) => versionOf(name))
    .filter((version): version is string => version !== undefined)
    .sort();
  const known = new Set(versions);
  const done = new Set(applied);
  const unknown = [...done].filter((version) => !known.has(version)).sort();
  if (unknown.length > 0) return { ok: false, problem: "applied_unknown", details: unknown };
  const pending = versions.filter((version) => !done.has(version));
  const top = [...done].sort().at(-1);
  const early = top === undefined ? [] : pending.filter((version) => version < top);
  if (early.length > 0) return { ok: false, problem: "out_of_order", details: early };
  return { ok: true, pending, applied: done.size, head: versions.at(-1) };
}

const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/**
 * The owner's command that restores `name` from `set` into a new, empty
 * remote database (docs/pogon/backup.md, "Udaljena meta"). Placeholders stand
 * where only the owner knows the value; the confirmation must equal the new
 * database's name, or backup:restore refuses (remote_not_confirmed).
 */
export function restoreCommand(set: string, name: string): string {
  return [
    "DUCTURA_RESTORE_URL='<postgres:// URL of the new_empty_database, as its owner>'",
    "DUCTURA_BACKUP_AGE_IDENTITY_FILE='<path of the age private key>'",
    "DUCTURA_RESTORE_CONFIRM='<new_empty_database>'",
    `pnpm backup:restore ${quote(set)} ${name} --remote`,
  ].join(" \\\n  ");
}

export type ReleaseLock =
  | { ok: true; release: () => Promise<void> }
  | { ok: false; problem: "release_running" | "lock_unavailable" };

export type ReleaseDeps = {
  /**
   * The release lock, held from preflight to the end: a second
   * release:migrate of the same database is refused while it is held.
   */
  lock: () => Promise<ReleaseLock>;
  /** Versions in schema_migrations; null when the table does not exist. */
  readApplied: () => Promise<string[] | null>;
  /** The copy of the database; the set directory and its dbmate version. */
  backup: () => Promise<{ set: string; dbmateVersion: string }>;
  /** migrate-locked.ts; its exit code. */
  migrate: () => Promise<number>;
  /** True once /api/v1/ready answered 200 within the timeout. */
  ready: () => Promise<boolean>;
};

export type ReleaseInput = {
  database: Database;
  migrations: Map<string, Buffer>;
  ledgerText: string | null;
};

/**
 * The four steps in order under the release lock; the exit code (0, 1 or 2).
 * The lock is released at the end, also after a failure.
 */
export async function runRelease(
  input: ReleaseInput,
  deps: ReleaseDeps,
  write: (line: string) => void,
): Promise<number> {
  let lock: ReleaseLock;
  try {
    lock = await deps.lock();
  } catch {
    lock = { ok: false, problem: "lock_unavailable" };
  }
  if (!lock.ok) {
    write(`[1/4] preflight: refused (${lock.problem}); nothing was changed`);
    return 2;
  }
  try {
    return await runSteps(input, deps, write);
  } finally {
    await lock.release().catch(() => {});
  }
}

async function runSteps(
  input: ReleaseInput,
  deps: ReleaseDeps,
  write: (line: string) => void,
): Promise<number> {
  const { database } = input;
  let applied: string[] | null;
  try {
    applied = await deps.readApplied();
  } catch {
    write(`[1/4] preflight: refused (ledger_unreadable); nothing was changed`);
    return 2;
  }
  const plan = planRelease(input.migrations, input.ledgerText, applied, database);
  if (!plan.ok) {
    write(`[1/4] preflight: refused (${plan.problem}); nothing was changed`);
    for (const detail of plan.details) write(`  ${detail}`);
    return 2;
  }
  if (plan.pending.length === 0) {
    write(`[1/4] preflight: ok, ${plan.applied} applied, nothing pending; no backup, no migration`);
    return 0;
  }
  write(`[1/4] preflight: ok, ${plan.applied} applied, ${plan.pending.length} pending:`);
  for (const version of plan.pending) write(`  ${version}`);

  let set: string;
  try {
    const copy = await deps.backup();
    set = copy.set;
    const top = [...(applied ?? [])].sort().at(-1);
    if (copy.dbmateVersion !== top) {
      write(
        `[2/4] backup: failed (backup_stale: the copy is at ${copy.dbmateVersion}, preflight saw ${top}); nothing was migrated`,
      );
      return 1;
    }
  } catch (error) {
    const code = error instanceof BackupError ? error.code : "dump_failed";
    write(`[2/4] backup: failed (${code}); nothing was migrated`);
    return 1;
  }
  // A migration run outside this script (migrate-locked.ts directly) is not
  // held off by the release lock: the ledger is read once more right before
  // the migration, and a change stops the release before anything migrates.
  const again = await deps.readApplied().catch(() => null);
  if (again === null || [...again].sort().join() !== [...(applied ?? [])].sort().join()) {
    write(
      `[2/4] backup: failed (ledger_changed: the database changed after preflight); nothing was migrated`,
    );
    return 1;
  }
  write(`[2/4] backup: ok, set ${set} (${database.name} at ${[...(applied ?? [])].sort().at(-1)})`);

  const restore = (): void => {
    write(
      "Way back: restore this copy (owner only, into a new empty database; this script never runs it):",
    );
    write(`  ${restoreCommand(set, database.name)}`);
    write("Or a forward-fix migration (docs/OPERATIONS.md §5).");
  };

  let code: number;
  try {
    code = await deps.migrate();
  } catch {
    code = 1;
  }
  if (code !== 0) {
    write(`[3/4] migrate: failed (exit ${code})`);
    const after = await deps.readApplied().catch(() => null);
    if (after !== null) {
      const now = new Set(after);
      const went = plan.pending.filter((version) => now.has(version));
      write(`  applied in this run: ${went.length === 0 ? "none" : went.join(", ")}`);
    } else {
      write("  applied in this run: unknown (ledger_unreadable)");
    }
    restore();
    return 1;
  }
  write(`[3/4] migrate: ok, ${plan.pending.length} applied, now at ${plan.head}`);

  let ready: boolean;
  try {
    ready = await deps.ready();
  } catch {
    ready = false;
  }
  if (!ready) {
    write("[4/4] ready: failed (/api/v1/ready did not answer 200 in time)");
    restore();
    return 1;
  }
  write("[4/4] ready: ok (/api/v1/ready 200)");
  write(`Release migration done. Keep the set ${set} until the release is accepted.`);
  return 0;
}

type Env = Readonly<Record<string, string | undefined>>;

export type ReleaseConfig = {
  database: Database;
  /** Owner URL without its password, and the role-less form for psql tools. */
  url: string;
  password: string | undefined;
  /** The same URL with role=<migrator>, for migrate-locked.ts. */
  migrateUrl: string;
  readyUrl: URL;
  readyTimeoutS: number;
  directory: string;
  recipient: string;
  /** DUCTURA_BACKUP_RETENTION_DAYS as `pnpm backup:create` reads it: the copy shares its directory. */
  retentionDays: number;
  pgBinDir: string | undefined;
};

/** The settings of argv and env, or the reason they are unusable. */
export function readConfig(argv: readonly string[], env: Env): ReleaseConfig | string {
  let name = "main";
  if (argv.length === 2 && argv[0] === "--database") name = argv[1] ?? "";
  else if (argv.length !== 0) return "usage: release:migrate [--database <name>]";
  let database: Database;
  try {
    database = databaseNamed(name);
  } catch {
    return `database_unknown (${name})`;
  }
  const raw = env[RELEASE_URL_ENV];
  if (raw === undefined || raw === "") return `url_missing (${RELEASE_URL_ENV})`;
  const split = splitPassword(raw);
  if (split === null) return `url_invalid (${RELEASE_URL_ENV})`;
  const owner = new URL(split.url);
  if ([...owner.searchParams.keys()].some((key) => key !== "sslmode")) {
    return `url_invalid (${RELEASE_URL_ENV}: the query may hold only sslmode)`;
  }
  const migrate = new URL(split.url);
  migrate.searchParams.append("role", database.migrator);
  const mismatch = urlMismatch(migrate.href, database);
  if (mismatch !== null) return `url_invalid (${RELEASE_URL_ENV}: ${mismatch})`;

  const readyText = env[READY_URL_ENV];
  let readyUrl: URL;
  try {
    readyUrl = new URL(readyText ?? "");
  } catch {
    return `ready_url_invalid (${READY_URL_ENV})`;
  }
  if (
    !["http:", "https:"].includes(readyUrl.protocol) ||
    readyUrl.pathname !== "/api/v1/ready" ||
    readyUrl.username !== "" ||
    readyUrl.password !== ""
  ) {
    return `ready_url_invalid (${READY_URL_ENV}: http(s)://<host>/api/v1/ready)`;
  }
  const timeoutText = env[READY_TIMEOUT_ENV];
  const readyTimeoutS =
    timeoutText === undefined || timeoutText === "" ? DEFAULT_READY_TIMEOUT_S : Number(timeoutText);
  if (
    !Number.isInteger(readyTimeoutS) ||
    readyTimeoutS < 1 ||
    readyTimeoutS > MAX_READY_TIMEOUT_S
  ) {
    return `ready_timeout_invalid (${READY_TIMEOUT_ENV})`;
  }
  const directory = env[BACKUP_DIR_ENV];
  if (directory === undefined || directory === "") return `directory_missing (${BACKUP_DIR_ENV})`;
  const recipient = env[AGE_RECIPIENT_ENV];
  if (recipient === undefined || !isAgeRecipient(recipient)) {
    return `recipient_invalid (${AGE_RECIPIENT_ENV})`;
  }
  // The copy goes into the directory of the nightly sets, and writing a set
  // removes the sets older than the retention: the same retention as
  // backup:create, or a release would cut the nightly sets short.
  const retentionText = env[RETENTION_ENV];
  const retentionDays =
    retentionText === undefined || retentionText === ""
      ? DEFAULT_RETENTION_DAYS
      : /^\d{1,4}$/.test(retentionText)
        ? Number(retentionText)
        : Number.NaN;
  if (!Number.isInteger(retentionDays) || retentionDays < 1 || retentionDays > MAX_RETENTION_DAYS) {
    return `retention_invalid (${RETENTION_ENV})`;
  }
  return {
    database,
    url: split.url,
    password: split.password,
    migrateUrl: migrate.href,
    readyUrl,
    readyTimeoutS,
    directory,
    recipient,
    retentionDays,
    pgBinDir: env[PG_BIN_DIR_ENV] || undefined,
  };
}

/** schema_migrations as the migrator (the ledger is the migrator's alone, D-91 (6)). */
export async function readAppliedVersions(
  config: ReleaseConfig,
  launch: Launch,
): Promise<string[] | null> {
  // The table is read only when it exists: query_to_xml runs the inner query
  // only in the ELSE branch, so a database without a ledger answers "missing".
  const result = await runPsql(launch, config.pgBinDir, config, [
    `SET ROLE "${config.database.migrator}"`,
    `SELECT CASE WHEN to_regclass('public.schema_migrations') IS NULL THEN 'missing'
       ELSE 'versions:' || coalesce((xpath('/row/v/text()', query_to_xml(
         'SELECT string_agg(version::text, '','' ORDER BY version) AS v FROM public.schema_migrations',
         false, true, '')))[1]::text, '') END`,
  ]);
  const out = result.stdout.trim();
  if (result.code !== 0) throw new Error("ledger_unreadable");
  if (out === "missing") return null;
  if (!out.startsWith("versions:")) throw new Error("ledger_unreadable");
  const versions = out
    .slice("versions:".length)
    .split(",")
    .filter((v) => v !== "");
  if (!versions.every((v) => /^\d{1,32}$/.test(v))) throw new Error("ledger_unreadable");
  return versions;
}

/** Polls `url` until 200 or `timeoutS`; waits Retry-After (1 to 10 s) between tries. */
export async function waitReady(
  url: URL,
  timeoutS: number,
  fetcher: typeof fetch = fetch,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => number = Date.now,
): Promise<boolean> {
  const deadline = now() + timeoutS * 1000;
  for (;;) {
    let wait = 2000;
    try {
      const response = await fetcher(url, { signal: AbortSignal.timeout(5000), redirect: "error" });
      await response.body?.cancel().catch(() => {});
      if (response.status === 200) return true;
      const after = Number(response.headers.get("retry-after"));
      if (Number.isFinite(after) && after > 0) wait = Math.min(10, Math.max(1, after)) * 1000;
    } catch {
      // Not reachable yet: try again until the deadline.
    }
    if (now() + wait > deadline) return false;
    await sleep(wait);
  }
}

/** Runs migrate-locked.ts as a child: password only as PGPASSWORD, output passed through. */
export function runMigrateLocked(
  config: ReleaseConfig,
  launch: Launch,
  write: (line: string) => void,
): Promise<number> {
  const child = launch(
    process.execPath,
    [MIGRATE_LOCKED, "--database", config.database.name, "--url", config.migrateUrl],
    config.password === undefined ? {} : { PGPASSWORD: config.password },
  );
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding("utf8");
    let rest = "";
    stream?.on("data", (chunk: string) => {
      const lines = (rest + chunk).split("\n");
      rest = lines.pop() ?? "";
      for (const line of lines) write(`  | ${line}`);
    });
    stream?.on("end", () => rest !== "" && write(`  | ${rest}`));
  }
  child.stdin?.end();
  // A signal to this process goes on to migrate-locked.ts, which stops dbmate
  // (its transaction rolls back) and releases its lock; this process waits for
  // it instead of exiting while migrations still run.
  const kill = (signal: NodeJS.Signals): void => {
    (child as { kill?: (signal: NodeJS.Signals) => boolean }).kill?.(signal);
  };
  const onInt = (): void => kill("SIGINT");
  const onTerm = (): void => kill("SIGTERM");
  process.on("SIGINT", onInt);
  process.on("SIGTERM", onTerm);
  return new Promise<number>((resolve) => {
    child.once("error", () => resolve(1));
    child.once("close", (code: number | null) => resolve(code ?? 1));
  }).finally(() => {
    process.off("SIGINT", onInt);
    process.off("SIGTERM", onTerm);
  });
}

/** The key of the release lock; not the key of migrate-locked.ts, so /api/v1/ready ignores it. */
export const RELEASE_LOCK_KEY = "4207120261129";

/**
 * Takes the release lock on a psql session that stays open (stdin is kept
 * open) until `release`; pg_try_advisory_lock, so a second release of the
 * same database is refused instead of waiting.
 */
export function holdReleaseLock(config: ReleaseConfig, launch: Launch): Promise<ReleaseLock> {
  const psql =
    config.pgBinDir === undefined || config.pgBinDir === ""
      ? "psql"
      : join(config.pgBinDir, "psql");
  let child: ReturnType<Launch>;
  try {
    child = launch(
      psql,
      [
        "--no-psqlrc",
        "--no-password",
        "--tuples-only",
        "--no-align",
        "--quiet",
        "--set=ON_ERROR_STOP=1",
        `--dbname=${config.url}`,
        "--file=-",
      ],
      config.password === undefined ? {} : { PGPASSWORD: config.password },
    );
  } catch {
    return Promise.resolve({ ok: false, problem: "lock_unavailable" });
  }
  const closed = new Promise<void>((resolve) => {
    child.once("error", () => resolve());
    child.once("close", () => resolve());
  });
  const release = async (): Promise<void> => {
    child.stdin?.end();
    await closed;
  };
  child.stderr?.resume();
  child.stdin?.on("error", () => {});
  return new Promise((resolve) => {
    let out = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      out += chunk;
      if (!out.includes("\n")) return;
      const answer = out.trim();
      if (answer === "t") resolve({ ok: true, release });
      else {
        void release();
        resolve({ ok: false, problem: answer === "f" ? "release_running" : "lock_unavailable" });
      }
    });
    void closed.then(() => resolve({ ok: false, problem: "lock_unavailable" }));
    child.stdin?.write(`SELECT pg_catalog.pg_try_advisory_lock(${RELEASE_LOCK_KEY}::bigint);\n`);
  });
}

export async function main(
  argv: readonly string[],
  env: Env,
  write: (line: string) => void,
  launch: Launch = processLaunch(env["PATH"]),
  encryptorOf: (recipient: string) => Encryptor = (recipient) =>
    ageEncryptor({ launch, recipient }),
): Promise<number> {
  const config = readConfig(argv, env);
  if (typeof config === "string") {
    write(`release:migrate refused: ${config}; nothing was changed`);
    return 2;
  }
  const { database } = config;
  let migrations: Map<string, Buffer>;
  let ledgerText: string | null;
  try {
    migrations = readMigrations(join(ROOT, database.migrationsDir));
  } catch {
    write("[1/4] preflight: refused (ledger_mismatch: the migrations cannot be read)");
    return 2;
  }
  try {
    ledgerText = readFileSync(join(ROOT, database.ledger), "utf8");
  } catch {
    ledgerText = null;
  }
  return runRelease(
    { database, migrations, ledgerText },
    {
      lock: () => holdReleaseLock(config, launch),
      readApplied: () => readAppliedVersions(config, launch),
      backup: async () => {
        const result = await createDatabaseBackup({
          databases: [{ name: database.name, url: config.url, password: config.password }],
          directory: config.directory,
          encryptor: encryptorOf(config.recipient),
          launch,
          retentionDays: config.retentionDays,
          pgBinDir: config.pgBinDir,
        });
        const entry = result.manifest.databases[0];
        return { set: result.set, dbmateVersion: entry?.dbmateVersion ?? "" };
      },
      migrate: () => runMigrateLocked(config, launch, write),
      ready: () => waitReady(config.readyUrl, config.readyTimeoutS),
    },
    write,
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main(process.argv.slice(2), process.env, (line) =>
    process.stdout.write(`${line}\n`),
  );
}
