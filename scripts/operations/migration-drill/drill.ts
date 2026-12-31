// Local migration drill (POG-MIGRACIJE, M11.2; DAN-5, DAN-298; Ductus
// docs/backend/baza-i-pogon.md §4.8, D-91 (7); runbook docs/OPERATIONS.md §4).
// It rehearses the way back of a release on a throwaway database of the local
// cluster:
//
//   1. a new database is migrated up to version X. dbmate up has no target
//      version, so it runs over a temporary directory holding the migrations
//      up to and including X;
//   2. it is filled with invented rows (drill-seed.sql) and its state is taken:
//      schema digest, row count of every table, the applied versions;
//   3. a copy is taken through server/backup (POG-BACKUP);
//   4. the database is migrated to HEAD (db/main/migrations), and must differ;
//   5. the copy is restored into a new empty database, whose schema, row
//      counts and versions must equal the state at X.
//
// Only a loopback cluster is accepted (target_not_local); production and
// staging are never touched from here. Every drill database and the
// temporary directories are removed at the end, also after a failure. The
// copy is encrypted with a random key that lives only in this process,
// because the drill tests the migrations and the restore, not age (covered by
// server/backup/age-encryptor.test.ts).
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { finished, pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

import {
  BackupError,
  createDatabaseBackup,
  restoreDatabaseBackup,
  type Encryptor,
  type Launch,
} from "../../../server/backup/index.ts";
import { startDbmate, versionOf } from "../../db/index.ts";
import { processLaunch, splitPassword } from "../backup/index.ts";
import { runPsql, type PsqlTarget } from "../release-migrate/index.ts";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
export const HEAD_MIGRATIONS_DIR = join(ROOT, "db/main/migrations");
const MIGRATOR_SQL = join(ROOT, "db/main/local/migrator.sql");
const SEED_SQL = fileURLToPath(new URL("./drill-seed.sql", import.meta.url));
const MIGRATOR = "ductus_migrator";
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type DrillProblem =
  | "target_not_local"
  | "version_invalid"
  | "version_unknown"
  | "version_not_older"
  | "migrate_to_version_failed"
  | "seed_failed"
  | "backup_failed"
  | "migrate_to_head_failed"
  | "head_not_different"
  | "restore_failed"
  | "schema_differs"
  | "rows_differ"
  | "versions_differ";

export type DatabaseState = {
  /** One line per schema object (catalog digest), sorted. */
  schema: string[];
  /** Row count of every table, by qualified name. */
  rows: Record<string, number>;
  /** Versions in schema_migrations, sorted. */
  versions: string[];
};

export type DrillReport =
  | {
      ok: true;
      version: string;
      head: string;
      tables: number;
      rows: number;
      /** Schema lines that HEAD added or changed relative to X. */
      headChanges: number;
      durationsMs: Record<string, number>;
    }
  | { ok: false; problem: DrillProblem; detail?: string[] };

/** A cluster URL the drill may use: loopback only, query at most sslmode. */
export function isLocalCluster(url: string): boolean {
  if (url.includes("#")) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return (
    (parsed.protocol === "postgres:" || parsed.protocol === "postgresql:") &&
    LOOPBACK.has(parsed.hostname.toLowerCase()) &&
    [...parsed.searchParams.keys()].every((key) => key === "sslmode")
  );
}

/** The migration files of `names` with a version up to and including `version`. */
export function migrationsUpTo(names: readonly string[], version: string): string[] {
  return names.filter((name) => {
    const own = versionOf(name);
    return own !== undefined && own <= version;
  });
}

/** Why `version` cannot be X for the migrations `names`, or null. */
export function versionProblem(
  names: readonly string[],
  version: string,
): "version_invalid" | "version_unknown" | "version_not_older" | null {
  if (!/^\d{14}$/.test(version)) return "version_invalid";
  const versions = names.map((name) => versionOf(name)).filter((v) => v !== undefined);
  if (!versions.includes(version)) return "version_unknown";
  return versions.some((v) => v > version) ? null : "version_not_older";
}

/** The lines of `after` that are not in `before`. */
export function schemaChanges(before: readonly string[], after: readonly string[]): string[] {
  const known = new Set(before);
  return after.filter((line) => !known.has(line));
}

/** An Encryptor with a random key held only by this process. */
export function ephemeralEncryptor(): Encryptor {
  const key = randomBytes(32);
  const iv = randomBytes(16);
  return {
    kind: "drill-aes-256-ctr",
    async encrypt(plain, target) {
      await pipeline(
        plain,
        createCipheriv("aes-256-ctr", key, iv),
        createWriteStream(target, { flags: "wx", mode: 0o600 }),
      );
    },
    async decrypt(source, plain) {
      // As in the age adapter: when pg_restore stops early and closes its
      // input, the rest is dropped and the restore reports its own failure.
      const decipher = createDecipheriv("aes-256-ctr", key, iv);
      const stop = (): void => {
        decipher.unpipe(plain);
        decipher.resume();
      };
      plain.on("error", stop);
      plain.once("close", stop);
      const read = pipeline(createReadStream(source), decipher);
      const drained = finished(decipher);
      decipher.pipe(plain);
      try {
        await Promise.all([read, drained]);
      } catch (error) {
        plain.end();
        throw error;
      }
    },
  };
}

const SYSTEM = `n.nspname NOT IN ('pg_catalog', 'information_schema')
  AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'`;

/**
 * The catalog queries of the digest; each row is one `line`. Two forms that
 * pg_dump and pg_restore change without changing the meaning are compared in
 * one form: an ACL equal to the owner's default is dumped as no GRANT and comes
 * back as NULL (so NULL reads as acldefault), and a CHECK expression is
 * re-parsed, so nested ANDs and ORs lose their parentheses (constraints and
 * trigger conditions are compared without parentheses).
 */
const DIGEST: readonly string[] = [
  `SELECT 'schema ' || n.nspname || ' owner=' || pg_get_userbyid(n.nspowner)
          || ' acl=' || coalesce(n.nspacl, acldefault('n', n.nspowner))::text AS line
     FROM pg_namespace n WHERE ${SYSTEM}`,
  `SELECT 'relation ' || c.relkind::text || ' ' || n.nspname || '.' || c.relname
          || ' owner=' || pg_get_userbyid(c.relowner)
          || ' acl=' || coalesce(c.relacl, acldefault(CASE c.relkind WHEN 'S' THEN 's' ELSE 'r' END::"char", c.relowner))::text
          || ' rls=' || c.relrowsecurity::text || '/' || c.relforcerowsecurity::text AS line
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE ${SYSTEM} AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')`,
  `SELECT 'column ' || n.nspname || '.' || c.relname || '.' || a.attname || ' '
          || format_type(a.atttypid, a.atttypmod) || ' notnull=' || a.attnotnull
          || ' default=' || coalesce(pg_get_expr(d.adbin, d.adrelid), '') AS line
     FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE ${SYSTEM} AND c.relkind IN ('r', 'p', 'v', 'm', 'f') AND a.attnum > 0 AND NOT a.attisdropped`,
  `SELECT 'constraint ' || n.nspname || '.' || c.relname || '.' || k.conname || ' '
          || regexp_replace(pg_get_constraintdef(k.oid), '[()]', '', 'g') AS line
     FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${SYSTEM}`,
  `SELECT 'index ' || pg_get_indexdef(i.indexrelid) AS line
     FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${SYSTEM}`,
  `SELECT 'function ' || n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid)
          || ') owner=' || pg_get_userbyid(p.proowner)
          || ' acl=' || coalesce(p.proacl, acldefault('f', p.proowner))::text
          || ' md5=' || md5(pg_get_functiondef(p.oid)) AS line
     FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE ${SYSTEM} AND p.prokind IN ('f', 'p')`,
  `SELECT 'policy ' || schemaname || '.' || tablename || '.' || policyname || ' ' || cmd
          || ' ' || permissive || ' roles=' || roles::text || ' using=' || coalesce(qual, '')
          || ' check=' || coalesce(with_check, '') AS line
     FROM pg_policies`,
  `SELECT 'trigger ' || regexp_replace(pg_get_triggerdef(t.oid), '[()]', '', 'g')
          || ' enabled=' || t.tgenabled::text AS line
     FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace WHERE ${SYSTEM} AND NOT t.tgisinternal`,
  `SELECT 'enum ' || n.nspname || '.' || t.typname || ' '
          || string_agg(e.enumlabel, ',' ORDER BY e.enumsortorder) AS line
     FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
     JOIN pg_namespace n ON n.oid = t.typnamespace GROUP BY n.nspname, t.typname`,
  `SELECT 'extension ' || extname || ' ' || extversion AS line FROM pg_extension`,
];

/** A database of the drill's cluster as psql and server/backup take it. */
type Target = PsqlTarget;

// Each line leaves psql hex-encoded, so a newline inside a definition (a
// CHECK with a literal line break) cannot split it.
const hexLines = (query: string, prefix: string): string =>
  `SELECT encode(convert_to('${prefix}' || line, 'UTF8'), 'hex') FROM (${query}) AS q;`;

const STATE_SQL = [
  ...DIGEST.map((query) => hexLines(query, "s ")),
  // Row counts in one statement: query_to_xml runs a count per table.
  hexLines(
    `SELECT format('%I.%I', n.nspname, c.relname) || ' ' || (xpath('/row/n/text()',
            query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname),
            false, true, '')))[1]::text AS line
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE ${SYSTEM} AND c.relkind IN ('r', 'p')`,
    "r ",
  ),
  // The ledger only when it exists (query_to_xml runs only in the ELSE branch).
  hexLines(
    `SELECT v AS line FROM unnest(string_to_array(CASE
       WHEN to_regclass('public.schema_migrations') IS NULL THEN ''
       ELSE (xpath('/row/v/text()', query_to_xml(
         'SELECT string_agg(version::text, '','') AS v FROM public.schema_migrations',
         false, true, '')))[1]::text END, ',')) AS v`,
    "v ",
  ),
].join("\n");

/** Schema digest, row counts and applied versions of the database `target`. */
export async function readState(
  launch: Launch,
  pgBinDir: string | undefined,
  target: Target,
): Promise<DatabaseState> {
  const result = await runPsql(launch, pgBinDir, target, [], STATE_SQL);
  if (result.code !== 0) throw new Error("state_unreadable");
  const schema: string[] = [];
  const rows: Record<string, number> = {};
  const versions: string[] = [];
  for (const hex of result.stdout.split("\n")) {
    if (hex === "") continue;
    const line = Buffer.from(hex, "hex").toString("utf8");
    const body = line.slice(2);
    if (line.startsWith("s ")) schema.push(body);
    else if (line.startsWith("v ")) versions.push(body);
    else if (line.startsWith("r ")) {
      const space = body.lastIndexOf(" ");
      rows[body.slice(0, space)] = Number(body.slice(space + 1));
    }
  }
  return { schema: schema.sort(), rows, versions: versions.sort() };
}

/** `target` pointing at `database` of the same cluster. */
function inCluster(target: Target, database: string): Target {
  const parsed = new URL(target.url);
  parsed.pathname = `/${database}`;
  return { url: parsed.href, password: target.password };
}

async function sql(
  launch: Launch,
  pgBinDir: string | undefined,
  target: Target,
  text: string,
): Promise<void> {
  const result = await runPsql(launch, pgBinDir, target, [], text);
  if (result.code !== 0) throw new Error("sql_failed");
}

/** dbmate up over `dir` as the migrator; resolves with dbmate's exit code. */
function dbmateUp(target: Target, dir: string, write: (line: string) => void): Promise<number> {
  const migrator = new URL(target.url);
  migrator.searchParams.set("sslmode", migrator.searchParams.get("sslmode") ?? "disable");
  migrator.searchParams.append("role", MIGRATOR);
  const env: NodeJS.ProcessEnv = { PATH: process.env["PATH"] };
  if (target.password !== undefined) env["PGPASSWORD"] = target.password;
  const child = startDbmate(migrator.href, { stdio: ["ignore", "pipe", "pipe"], env }, dir);
  let tail = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding("utf8");
    stream?.on("data", (chunk: string) => {
      tail = (tail + chunk).slice(-4000);
    });
  }
  return new Promise((resolve) => {
    child.once("error", () => resolve(1));
    child.once("close", (code) => {
      if (code !== 0) for (const line of tail.split("\n").slice(-20)) write(`  | ${line}`);
      resolve(code ?? 1);
    });
  });
}

export type DrillOptions = {
  /** postgres:// URL of a superuser of the local cluster (any database of it). */
  clusterUrl: string;
  /** X: the version the drill migrates to first and restores back to. */
  version: string;
  /** The migrations at HEAD (default db/main/migrations). */
  migrationsDir?: string;
  /** Directory of pg_dump, pg_restore and psql (default PATH). */
  pgBinDir?: string | undefined;
  launch?: Launch;
  write?: (line: string) => void;
  /** The suffix of the drill databases (default random). */
  suffix?: string;
};

/** Runs the drill; every drill database and temporary directory is removed at the end. */
export async function runMigrationDrill(options: DrillOptions): Promise<DrillReport> {
  const write = options.write ?? (() => {});
  if (!isLocalCluster(options.clusterUrl)) return { ok: false, problem: "target_not_local" };
  const headDir = options.migrationsDir ?? HEAD_MIGRATIONS_DIR;
  const names = (await readdir(headDir)).filter((name) => name.endsWith(".sql")).sort();
  const problem = versionProblem(names, options.version);
  if (problem !== null) return { ok: false, problem };
  const head =
    names
      .map((name) => versionOf(name))
      .filter((v) => v !== undefined)
      .sort()
      .at(-1) ?? "";

  const suffix = options.suffix ?? randomBytes(4).toString("hex");
  const source = `migration_drill_${suffix}`;
  const restored = `migration_drill_${suffix}_restored`;
  const cluster = splitPassword(options.clusterUrl);
  if (cluster === null) return { ok: false, problem: "target_not_local" };
  const sourceDb = inCluster(cluster, source);
  const restoredDb = inCluster(cluster, restored);
  const admin = inCluster(cluster, "postgres");
  const work = await mkdtemp(join(tmpdir(), "migration-drill-"));
  const durationsMs: Record<string, number> = {};
  const timed = async <T>(step: string, run: () => Promise<T>): Promise<T> => {
    const started = performance.now();
    try {
      return await run();
    } finally {
      durationsMs[step] = Math.round(performance.now() - started);
    }
  };
  const launch = options.launch ?? processLaunch(process.env["PATH"]);
  const encryptor = ephemeralEncryptor();

  try {
    // 1. Up to X, from a directory that holds only the migrations up to X.
    const upToDir = join(work, "migrations");
    await mkdir(upToDir);
    const upTo = migrationsUpTo(names, options.version);
    for (const name of upTo) await copyFile(join(headDir, name), join(upToDir, name));
    await sql(launch, options.pgBinDir, admin, `CREATE DATABASE ${source}`);
    await sql(launch, options.pgBinDir, sourceDb, await readFile(MIGRATOR_SQL, "utf8"));
    const toX = await timed("migrateToVersion", () => dbmateUp(sourceDb, upToDir, write));
    if (toX !== 0) return { ok: false, problem: "migrate_to_version_failed" };
    write(
      JSON.stringify({
        step: "migrate_to_version",
        ok: true,
        version: options.version,
        migrations: upTo.length,
      }),
    );

    // 2. Invented rows, then the state at X.
    try {
      await sql(launch, options.pgBinDir, sourceDb, await readFile(SEED_SQL, "utf8"));
    } catch {
      return { ok: false, problem: "seed_failed" };
    }
    const atX = await readState(launch, options.pgBinDir, sourceDb);
    const rowsAtX = Object.values(atX.rows).reduce((total, n) => total + n, 0);
    write(
      JSON.stringify({
        step: "seed",
        ok: true,
        tables: Object.keys(atX.rows).length,
        rows: rowsAtX,
      }),
    );

    // 3. The copy, through POG-BACKUP.
    let set: string;
    try {
      const backup = await timed("backup", () =>
        createDatabaseBackup({
          databases: [{ name: "main", url: sourceDb.url, password: sourceDb.password }],
          directory: join(work, "backups"),
          encryptor,
          launch,
          pgBinDir: options.pgBinDir,
        }),
      );
      set = backup.set;
      write(
        JSON.stringify({
          step: "backup",
          ok: true,
          dbmateVersion: backup.manifest.databases[0]?.dbmateVersion,
        }),
      );
    } catch (error) {
      const code = error instanceof BackupError ? error.code : "dump_failed";
      return { ok: false, problem: "backup_failed", detail: [code] };
    }

    // 4. Up to HEAD; the database must now differ from X.
    const toHead = await timed("migrateToHead", () => dbmateUp(sourceDb, headDir, write));
    if (toHead !== 0) return { ok: false, problem: "migrate_to_head_failed" };
    const atHead = await readState(launch, options.pgBinDir, sourceDb);
    const headChanges = schemaChanges(atX.schema, atHead.schema).length;
    if (
      atHead.versions.at(-1) !== head ||
      (headChanges === 0 && atHead.versions.length === atX.versions.length)
    ) {
      return { ok: false, problem: "head_not_different" };
    }
    write(JSON.stringify({ step: "migrate_to_head", ok: true, head, schemaChanges: headChanges }));

    // 5. The copy into a new empty database, which must equal X.
    await sql(launch, options.pgBinDir, admin, `CREATE DATABASE ${restored}`);
    try {
      await timed("restore", () =>
        restoreDatabaseBackup({
          set,
          name: "main",
          targetUrl: restoredDb.url,
          targetPassword: restoredDb.password,
          encryptor,
          launch,
          pgBinDir: options.pgBinDir,
        }),
      );
    } catch (error) {
      const code = error instanceof BackupError ? error.code : "restore_failed";
      return { ok: false, problem: "restore_failed", detail: [code] };
    }
    const back = await readState(launch, options.pgBinDir, restoredDb);
    const missing = schemaChanges(back.schema, atX.schema);
    const extra = schemaChanges(atX.schema, back.schema);
    if (missing.length + extra.length > 0) {
      return {
        ok: false,
        problem: "schema_differs",
        detail: [...missing.map((l) => `- ${l}`), ...extra.map((l) => `+ ${l}`)].slice(0, 50),
      };
    }
    const tables = new Set([...Object.keys(atX.rows), ...Object.keys(back.rows)]);
    const rowDiffs = [...tables]
      .filter((name) => atX.rows[name] !== back.rows[name])
      .map((name) => `${name}: ${atX.rows[name] ?? "none"} -> ${back.rows[name] ?? "none"}`);
    if (rowDiffs.length > 0)
      return { ok: false, problem: "rows_differ", detail: rowDiffs.slice(0, 50) };
    if (back.versions.join() !== atX.versions.join())
      return { ok: false, problem: "versions_differ" };
    write(JSON.stringify({ step: "restore", ok: true, tables: tables.size, rows: rowsAtX }));
    return {
      ok: true,
      version: options.version,
      head,
      tables: tables.size,
      rows: rowsAtX,
      headChanges,
      durationsMs,
    };
  } finally {
    for (const database of [restored, source]) {
      await sql(
        launch,
        options.pgBinDir,
        admin,
        `DROP DATABASE IF EXISTS ${database} WITH (FORCE)`,
      ).catch(() => {});
    }
    await rm(work, { recursive: true, force: true });
  }
}
