import { randomBytes } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createRateLimitSettingsReader } from "../../server/database/settings/index.ts";
import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// ARH-S5g: settings.rate_limits() on real PostgreSQL, called without a session
// by a login that is only a member of ductus_app. The rights of the other roles
// are in db/main/tests/030-institution-access-matrix.sql. The login exists only
// while this file runs, and a row that was already stored is left alone.
const ADMIN_URL = requireLoopbackDatabaseUrl(
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura",
  "DATABASE_URL must be a local database",
);
const APP_LOGIN = "it_rate_limit_settings_app";
const KEY = "network.rate_limit_default_per_ip";
const password = randomBytes(24).toString("hex");
const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
let app: pg.Pool;

let seededRow: string | undefined;

beforeAll(async () => {
  await admin.query(`DROP ROLE IF EXISTS ${APP_LOGIN}`);
  const ddl = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [APP_LOGIN, password],
  );
  await admin.query(ddl.rows[0]!.ddl);
  const made = await admin.query<{ id: string }>(
    `INSERT INTO settings.value (level, key, value) VALUES ('network_security', $1, '77')
     ON CONFLICT DO NOTHING RETURNING id`,
    [KEY],
  );
  seededRow = made.rows[0]?.id;
  const url = new URL(ADMIN_URL);
  url.username = APP_LOGIN;
  url.password = password;
  app = new pg.Pool({ connectionString: url.href, max: 1 });
});

afterAll(async () => {
  await app?.end();
  try {
    if (seededRow !== undefined)
      await admin.query("DELETE FROM settings.value WHERE id = $1", [seededRow]);
  } finally {
    await admin.query(`DROP ROLE IF EXISTS ${APP_LOGIN}`);
    await admin.end();
  }
});

it("reads the stored limit as a number, without a session, as a member of ductus_app", async () => {
  const stored = await admin.query<{ value: unknown }>(
    `SELECT value FROM settings.value WHERE level = 'network_security' AND key = $1
        AND institution_id IS NULL AND user_id IS NULL AND course_id IS NULL`,
    [KEY],
  );
  const values = await createRateLimitSettingsReader((text) => app.query(text))();
  expect(typeof values.get(KEY)).toBe("number");
  expect(values.get(KEY)).toBe(stored.rows[0]?.value);
  expect([...values.keys()].every((key) => key.startsWith("network.rate_limit_"))).toBe(true);
});

it("leaves the table itself closed to that login", async () => {
  await expect(app.query("SELECT 1 FROM settings.value")).rejects.toMatchObject({ code: "42501" });
});
