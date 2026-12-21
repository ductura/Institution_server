// POG-BACKUP (DAN-1016, DAN-889 part 1, DAN-1021) acceptance against the
// local stack (CI: main and legal on 127.0.0.1:54329, logs on :54330). Each
// stack database is cloned (CREATE DATABASE ... TEMPLATE), so the stack itself
// is never touched. Other test files leave rows that break a validated foreign
// key (written with session_replication_role = replica); a faithful dump of
// such rows cannot be restored, so they are removed from the clone only, and
// their count is printed. Every clone is backed up with the real pg_dump into
// one encrypted set, each is restored with the real pg_restore into a fresh
// database, and every table must have the same row count and checksum. The durations are measured and
// printed. CI has no age, so a test encryptor (AES-256-CTR with a random key)
// stands in for it; server/backup/age-encryptor.test.ts covers the adapter and
// the PR carries a local run with the real age. A remote target without the
// confirmation is refused before anything starts.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { createReadStream, createWriteStream, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  BackupError,
  createDatabaseBackup,
  restoreDatabaseBackup,
  type CreateBackupResult,
  type Encryptor,
  type Launch,
} from "../../server/backup/index.ts";
import { processLaunch, splitPassword } from "../../scripts/operations/backup/index.ts";
import { DATABASES } from "../../scripts/db/index.ts";
import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

const MAIN_URL = requireLoopbackDatabaseUrl(
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura",
  "The backup test runs only against a loopback main database (DATABASE_URL).",
);
const LOGS_URL = requireLoopbackDatabaseUrl(
  process.env.LOGS_DATABASE_URL ??
    "postgres://ductus:ductus-logs-local-only@127.0.0.1:54330/ductus_logs",
  "The backup test runs only against a loopback logs database (LOGS_DATABASE_URL).",
);

/** The URL of `database` in the cluster of `clusterUrl`. */
function inCluster(clusterUrl: string, database: string): string {
  const url = new URL(clusterUrl);
  url.pathname = `/${database}`;
  return url.toString();
}

const CLUSTER: Record<string, string> = {
  "postgres-main": MAIN_URL,
  "postgres-logs": LOGS_URL,
};
const suffix = randomBytes(4).toString("hex");
const SOURCES = DATABASES.map((db) => {
  const stack = inCluster(CLUSTER[db.service] ?? MAIN_URL, db.database);
  return {
    name: db.name,
    stackDatabase: db.database,
    source: `backup_source_${suffix}_${db.name}`,
    restoredDatabase: `backup_restore_${suffix}_${db.name}`,
    url: inCluster(stack, `backup_source_${suffix}_${db.name}`),
  };
});
const TARGETS = SOURCES.map((source) => ({
  ...source,
  restored: inCluster(source.url, source.restoredDatabase),
}));

// Deletes, in the clone, the rows whose validated foreign key has no parent,
// until none is left (MATCH SIMPLE: a row with a NULL key column is kept).
// Triggers are off for the session, so append-only guards do not block it.
const DANGLING_CLEANUP = `
  SET session_replication_role = replica;
  CREATE TEMP TABLE backup_test_removed (n bigint);
  DO $$
  DECLARE fk record; deleted bigint; total bigint;
  BEGIN
    LOOP
      total := 0;
      FOR fk IN
        SELECT c.conrelid::regclass AS child, c.confrelid::regclass AS parent,
               (SELECT string_agg(format('c.%I = p.%I', a.attname, b.attname), ' AND ')
                  FROM unnest(c.conkey, c.confkey) AS k(ck, pk)
                  JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.ck
                  JOIN pg_attribute b ON b.attrelid = c.confrelid AND b.attnum = k.pk) AS joined,
               (SELECT string_agg(format('c.%I IS NOT NULL', a.attname), ' AND ')
                  FROM unnest(c.conkey) AS k(ck)
                  JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.ck) AS present
        FROM pg_constraint c
        WHERE c.contype = 'f' AND c.convalidated AND c.conparentid = 0
      LOOP
        EXECUTE format('DELETE FROM %s c WHERE %s AND NOT EXISTS (SELECT 1 FROM %s p WHERE %s)',
                       fk.child, fk.present, fk.parent, fk.joined);
        GET DIAGNOSTICS deleted = ROW_COUNT;
        total := total + deleted;
      END LOOP;
      INSERT INTO backup_test_removed VALUES (total);
      EXIT WHEN total = 0;
    END LOOP;
  END $$;
  SELECT coalesce(sum(n), 0)::int AS removed FROM backup_test_removed;`;
// CI sets PGBIN to PostgreSQL 17, the version of the server.
const PG_BIN_DIR = process.env.PGBIN;

const KEY = randomBytes(32);
const IV = randomBytes(16);
const testEncryptor: Encryptor = {
  kind: "test-aes-256-ctr",
  async encrypt(plain, target) {
    await pipeline(
      plain,
      createCipheriv("aes-256-ctr", KEY, IV),
      createWriteStream(target, { flags: "wx", mode: 0o600 }),
    );
  },
  async decrypt(source, plain) {
    await pipeline(createReadStream(source), createDecipheriv("aes-256-ctr", KEY, IV), plain);
  },
};

const launch = processLaunch(process.env.PATH);
const withoutPassword = (url: string): { url: string; password: string | undefined } => {
  const split = splitPassword(url);
  if (split === null) throw new Error("unusable test URL");
  return split;
};

type TableSum = { table: string; rows: number; sum: string };

/** Row count and checksum of every table outside the system schemas. */
async function tableSums(url: string): Promise<TableSum[]> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const tables = await client.query<{ table: string }>(`
      SELECT format('%I.%I', n.nspname, c.relname) AS table
      FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p')
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg\\_toast%' AND n.nspname NOT LIKE 'pg\\_temp%'
      ORDER BY 1`);
    const sums: TableSum[] = [];
    for (const { table } of tables.rows) {
      const result = await client.query<{ rows: number; sum: string }>(
        `SELECT count(*)::int AS rows,
                coalesce(md5(string_agg(t::text, E'\\n' ORDER BY t::text)), '') AS sum
         FROM ${table} t`,
      );
      const row = result.rows[0];
      sums.push({ table, rows: row?.rows ?? -1, sum: row?.sum ?? "" });
    }
    return sums;
  } finally {
    await client.end();
  }
}

async function cleanClone(url: string): Promise<number> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const results = (await client.query(DANGLING_CLEANUP)) as unknown as pg.QueryResult[];
    const last = results.at(-1) as pg.QueryResult<{ removed: number }> | undefined;
    return last?.rows[0]?.removed ?? 0;
  } finally {
    await client.end();
  }
}

async function admin(url: string, sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: inCluster(url, "postgres") });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

const directory = mkdtempSync(join(tmpdir(), "backup-restore-"));
let backup: CreateBackupResult;
let backupMs = 0;

const removedRows: Record<string, number> = {};

beforeAll(async () => {
  for (const source of SOURCES) {
    await admin(
      source.url,
      `CREATE DATABASE "${source.source}" TEMPLATE "${source.stackDatabase}"`,
    );
    removedRows[source.name] = await cleanClone(source.url);
  }
  const started = performance.now();
  backup = await createDatabaseBackup({
    databases: SOURCES.map((source) => ({ name: source.name, ...withoutPassword(source.url) })),
    directory,
    encryptor: testEncryptor,
    launch,
    pgBinDir: PG_BIN_DIR,
  });
  backupMs = Math.round(performance.now() - started);
  for (const target of TARGETS) {
    await admin(target.url, `CREATE DATABASE "${target.restoredDatabase}"`);
  }
}, 120_000);

afterAll(async () => {
  for (const target of TARGETS) {
    for (const database of [target.restoredDatabase, target.source]) {
      await admin(target.url, `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`).catch(() => {});
    }
  }
  rmSync(directory, { recursive: true, force: true }, 120_000);
}, 120_000);

describe("database backup and restore (POG-BACKUP)", () => {
  it("backs up every database of scripts/db/databases.ts, encrypted, with a manifest", async () => {
    expect(backup.manifest.databases.map((entry) => entry.name)).toEqual(
      DATABASES.map((db) => db.name),
    );
    expect(backup.manifest.encryption).toBe("test-aes-256-ctr");
    for (const entry of backup.manifest.databases) {
      const bytes = readFileSync(join(backup.set, entry.file));
      expect(bytes.length).toBe(entry.bytes);
      // pg_dump's custom format starts with PGDMP; the stored file must not.
      expect(bytes.subarray(0, 5).toString()).not.toBe("PGDMP");
      const source = SOURCES.find((s) => s.name === entry.name);
      const client = new pg.Client({ connectionString: source?.url });
      await client.connect();
      const version = await client.query<{ v: string }>(
        "SELECT max(version) AS v FROM public.schema_migrations",
      );
      await client.end();
      expect(entry.dbmateVersion).toBe(version.rows[0]?.v);
    }
  });

  it.each(TARGETS.map((target) => [target.name, target] as const))(
    "restores %s into a fresh database with the same rows in every table",
    async (name, target) => {
      const started = performance.now();
      const result = await restoreDatabaseBackup({
        set: backup.set,
        name,
        ...(() => {
          const split = withoutPassword(target.restored);
          return { targetUrl: split.url, targetPassword: split.password };
        })(),
        encryptor: testEncryptor,
        launch,
        pgBinDir: PG_BIN_DIR,
      }).catch((error: unknown) => {
        // Synthetic local data only: pg_restore's own words make a failure readable.
        throw new Error(
          `${String(error)}\n${error instanceof BackupError ? error.diagnostics : ""}`,
        );
      });
      const restoreMs = Math.round(performance.now() - started);
      const [before, after] = await Promise.all([
        tableSums(target.url),
        tableSums(target.restored),
      ]);
      expect(after).toEqual(before);
      expect(before.length).toBeGreaterThan(0);
      expect(before.reduce((total, table) => total + table.rows, 0)).toBeGreaterThan(0);
      const entry = backup.manifest.databases.find((e) => e.name === name);
      // The measured durations (DAN-1021): printed for the runbook and the PR.
      process.stdout.write(
        `${JSON.stringify({
          measured: "backup-restore",
          database: name,
          tables: before.length,
          rows: before.reduce((total, table) => total + table.rows, 0),
          bytes: entry?.bytes,
          dumpMs: entry?.durationMs,
          restoreMs,
          restoreReportedMs: result.durationMs,
          wholeBackupMs: backupMs,
          danglingRowsRemovedFromClone: removedRows[name],
        })}\n`,
      );
      expect(result.dbmateVersion).toBe(entry?.dbmateVersion);
    },
    120_000,
  );

  it("refuses a remote target without --remote and the confirmation, starting nothing", async () => {
    const started: string[] = [];
    const spy: Launch = (command, args, env) => {
      started.push(command);
      return launch(command, args, env);
    };
    const remote = "postgres://ductus@db.example.com:5432/ductura";
    for (const [flag, confirmation, code] of [
      [false, "ductura", "target_not_local"],
      [true, undefined, "remote_not_confirmed"],
      [true, "ductus_logs", "remote_not_confirmed"],
    ] as const) {
      await expect(
        restoreDatabaseBackup({
          set: backup.set,
          name: "main",
          targetUrl: remote,
          encryptor: testEncryptor,
          launch: spy,
          remote: { requested: flag, confirmation },
        }),
      ).rejects.toMatchObject({ code });
    }
    expect(started).toEqual([]);
  });
});
