// POG-MIGRACIJE (M11.2) acceptance on the real PostgreSQL of the local stack
// and CI (127.0.0.1:54329, `pnpm test:integration:pg`, CI "Testovi
// migracija"): the drill over the two last migrations of db/main/migrations.
// A throwaway database is migrated to the second to last version, filled,
// copied with the real pg_dump, migrated to HEAD, and the copy is restored
// with the real pg_restore into a new database, whose schema, row counts and
// versions must equal the state before HEAD. A HEAD that fails to migrate is
// reported, and every drill database is removed in both cases.
import { copyFileSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { processLaunch, splitPassword } from "../backup/index.ts";
import { runPsql } from "../release-migrate/index.ts";
import { HEAD_MIGRATIONS_DIR, runMigrationDrill } from "./index.ts";

const CLUSTER = (() => {
  const url = new URL(
    process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura",
  );
  url.pathname = "/postgres";
  url.search = "";
  return url.href;
})();
// CI sets PGBIN to PostgreSQL 17, the version of the server.
const PG_BIN_DIR = process.env.PGBIN;
const NAMES = readdirSync(HEAD_MIGRATIONS_DIR)
  .filter((name) => name.endsWith(".sql"))
  .sort();
const [SECOND_TO_LAST, LAST] = NAMES.slice(-2).map((name) => name.slice(0, 14));

async function drillDatabases(suffix: string): Promise<string[]> {
  const target = splitPassword(CLUSTER);
  if (target === null) throw new Error("unusable cluster URL");
  const result = await runPsql(processLaunch(process.env.PATH), PG_BIN_DIR, target, [
    `SELECT datname FROM pg_database WHERE datname LIKE 'migration_drill_${suffix}%'`,
  ]);
  expect(result.code).toBe(0);
  return result.stdout.split("\n").filter((line) => line !== "");
}

describe("migration drill on PostgreSQL (POG-MIGRACIJE)", () => {
  it("restores the copy taken at the second to last migration after HEAD", async () => {
    const lines: string[] = [];
    const report = await runMigrationDrill({
      clusterUrl: CLUSTER,
      version: SECOND_TO_LAST ?? "",
      pgBinDir: PG_BIN_DIR,
      suffix: "ci_ok",
      write: (line) => lines.push(line),
    });
    // Measured for the runbook (docs/OPERATIONS.md §4).
    process.stdout.write(`${JSON.stringify({ measured: "migration-drill", report })}\n`);
    expect(report).toMatchObject({ ok: true, version: SECOND_TO_LAST, head: LAST });
    if (!report.ok) return;
    expect(report.tables).toBeGreaterThan(0);
    expect(report.rows).toBeGreaterThan(0);
    expect(lines.map((line) => (JSON.parse(line) as { step: string }).step)).toEqual([
      "migrate_to_version",
      "seed",
      "backup",
      "migrate_to_head",
      "restore",
    ]);
    expect(await drillDatabases("ci_ok")).toEqual([]);
  }, 300_000);

  it("reports a HEAD that does not migrate, and leaves no drill database", async () => {
    const dir = mkdtempSync(join(tmpdir(), "drill-broken-head-"));
    try {
      for (const name of NAMES) copyFileSync(join(HEAD_MIGRATIONS_DIR, name), join(dir, name));
      writeFileSync(
        join(dir, "29991231000000_broken.sql"),
        "-- migrate:up\nSELECT public.no_such_function_in_the_drill();\n-- migrate:down\n",
      );
      const report = await runMigrationDrill({
        clusterUrl: CLUSTER,
        version: LAST ?? "",
        migrationsDir: dir,
        pgBinDir: PG_BIN_DIR,
        suffix: "ci_broken",
      });
      expect(report).toEqual({ ok: false, problem: "migrate_to_head_failed" });
      expect(await drillDatabases("ci_broken")).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 300_000);
});
