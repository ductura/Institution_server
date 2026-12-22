import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ARH-S5g: the migration removes the stored values of the seven request limits
// and records each removal. pgTAP sees only the finished schema; here a
// database of its own is migrated up to the one before, given rows, and then
// migrated as dbmate does it. Every value is invented.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  ADMIN_URL,
  "The migration test runs only against a loopback database (DATABASE_URL).",
);
const MIGRATIONS = fileURLToPath(new URL("../../db/main/migrations/", import.meta.url));
const TARGET = "20261226510000_rate_limit_settings.sql";
const NIL = "00000000-0000-0000-0000-000000000000";
const KEYS = [
  "network.rate_limit_default_per_account",
  "network.rate_limit_default_per_ip",
  "network.rate_limit_enroll_per_account",
  "network.rate_limit_enroll_per_ip",
  "network.rate_limit_login_per_ip",
  "network.rate_limit_save_per_account",
  "network.rate_limit_save_per_ip",
];
const OTHER_KEY = "network.example_other";

function sections(file: string) {
  const text = readFileSync(`${MIGRATIONS}${file}`, "utf8");
  const down = text.indexOf("-- migrate:down");
  if (!text.includes("-- migrate:up") || down < 0) throw new Error(`${file} is not a migration`);
  return { up: text.slice(0, down), down: text.slice(down) };
}

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
const name = `ductus_limits_${randomBytes(6).toString("hex")}`;
let db: pg.Client | undefined;

async function migrate(sql: string) {
  await db!.query("SET ROLE ductus_migrator");
  await db!.query(`BEGIN;\n${sql}\nCOMMIT;`);
  await db!.query("RESET ROLE");
}

const rows = async (sql: string) => (await db!.query<Record<string, unknown>>(sql)).rows;
const stored = () =>
  rows("SELECT level, key, value, bound FROM settings.value ORDER BY key, level");
const changes = () =>
  rows(`SELECT level, key, old_value AS "oldValue", new_value AS "newValue",
               old_bound AS "oldBound", new_bound AS "newBound", cause,
               changed_by AS "changedBy", changed_by_institution AS "changedByInstitution"
          FROM settings.change ORDER BY key`);

beforeAll(async () => {
  await admin.query(`CREATE DATABASE ${name} OWNER ductus_migrator`);
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  db = new pg.Client({ connectionString: url.href });
  await db.connect();
  const earlier = readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql") && file < TARGET)
    .sort();
  for (const file of earlier) await migrate(sections(file).up);
}, 300_000);

afterAll(async () => {
  await db?.end();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.end();
});

it("removes the stored limits with a record of each, and nothing else", async () => {
  // The last key has a bound alone: a row without a value goes as well.
  for (const [index, key] of KEYS.entries()) {
    const last = index === KEYS.length - 1;
    await db!.query(
      "INSERT INTO settings.value (level, key, value, bound) VALUES ('network_security', $1, $2, $3)",
      [key, last ? null : String(100 + index), last ? '{"max": 5000}' : null],
    );
  }
  await db!.query(
    `INSERT INTO settings.value (level, key, value)
     VALUES ('network_security', $1, '7'), ('system', $2, '8')`,
    [OTHER_KEY, KEYS[0]],
  );
  const kept = [
    { level: "system", key: KEYS[0], value: 8, bound: null },
    { level: "network_security", key: OTHER_KEY, value: 7, bound: null },
  ].sort((a, b) => (a.key! < b.key! ? -1 : 1));
  const recorded = KEYS.map((key, index) => {
    const last = index === KEYS.length - 1;
    return {
      level: "network_security",
      key,
      oldValue: last ? null : 100 + index,
      newValue: null,
      oldBound: last ? { max: 5000 } : null,
      newBound: null,
      cause: "set",
      changedBy: NIL,
      changedByInstitution: NIL,
    };
  });

  const { up, down } = sections(TARGET);
  await migrate(up);
  expect(await stored()).toEqual(kept);
  expect(await changes()).toEqual(recorded);
  expect(await rows("SELECT * FROM settings.rate_limits()")).toEqual([]);

  // The way back restores no value; with none stored, up records nothing more.
  await migrate(down);
  expect(await stored()).toEqual(kept);
  await migrate(up);
  expect(await stored()).toEqual(kept);
  expect(await changes()).toEqual(recorded);
});
