import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// RITAM-ROK-SRV, part C1 (D-338), migration 20261227499000. pgTAP runs in one transaction. Here two
// administrators write the retention rule of the same faculty and type of work at the same time: the
// second waits, both changes are in the trail in the order in which they took effect, and the trail's
// last rule is the one in force. A database of its own, since the race needs committed rows. People
// are the invented ones of the shared fixture. Loopback only.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  ADMIN_URL,
  "The migration test runs only against a loopback database (DATABASE_URL).",
);
const MIGRATIONS = fileURLToPath(new URL("../../db/main/migrations/", import.meta.url));
const FIXTURE = new URL("../../db/main/tests/fixtures/institution.inc", import.meta.url);
const FAK_A = "00000000-0000-4000-8000-00000000000a";
/** The session token of iva, the administrator. */
const IVA = "C".repeat(43);
/** The session token of vesna, made the second administrator here. */
const VESNA = "A".repeat(43);
const VESNA_ID = "00000000-0000-4000-8000-000000000101";
const IVA_ID = "00000000-0000-4000-8000-000000000103";

function up(file: string) {
  const text = readFileSync(`${MIGRATIONS}${file}`, "utf8");
  const down = text.indexOf("-- migrate:down");
  if (!text.includes("-- migrate:up") || down < 0)
    throw new Error(`${file} is not a dbmate migration`);
  return text.slice(0, down);
}

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
const name = `ductus_retention_rule_${randomBytes(6).toString("hex")}`;
const clients: pg.Client[] = [];
let migrator: pg.Client;
let first: pg.Client;
let second: pg.Client;

async function connect(options?: string): Promise<pg.Client> {
  const url = new URL(ADMIN_URL);
  url.pathname = `/${name}`;
  const client = new pg.Client({ connectionString: url.href, options });
  await client.connect();
  clients.push(client);
  return client;
}

/** Writes the seminar papers of the faculty as `years` from the list of the same number. */
async function put(client: pg.Client, token: string, years: number) {
  await client.query("SELECT set_config('app.session_token', $1, true)", [token]);
  await client.query("SET LOCAL ROLE ductus_app");
  await client.query(
    `SELECT institution.admin_set_retention_rule('jedini-test', 'seminar_paper', 'years', $1, 'closed', $2, NULL)`,
    [years, `Popis ${years} (test)`],
  );
}
async function waitUntilBlocked(client: pg.Client) {
  const pid = (client as unknown as { processID: number }).processID;
  for (let turn = 0; turn < 200; turn += 1) {
    const { rows } = await admin.query<{ blocked: boolean }>(
      "SELECT cardinality(pg_blocking_pids($1)) > 0 AS blocked",
      [pid],
    );
    if (rows[0]!.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("the second transaction never waited for the first");
}
const inForce = async () =>
  (
    await first.query<{ rule: string }>(
      "SELECT years || ' ' || list_name || ' ' || changed_by AS rule FROM institution.retention_rule",
    )
  ).rows.map((row) => row.rule);
/** The changes after the first `skip`, by the time the trail holds. */
const trail = async (skip = 0) =>
  (
    await first.query<{ change: string }>(
      `SELECT concat_ws(' ', coalesce(from_rule ->> 'years', '-'), to_rule ->> 'years', actor_id) AS change
         FROM audit.retention_rule_event ORDER BY occurred_at OFFSET $1`,
      [skip],
    )
  ).rows.map((row) => row.change);

beforeAll(async () => {
  await admin.query(`CREATE DATABASE ${name} OWNER ductus_migrator`);
  migrator = await connect("-c role=ductus_migrator");
  first = await connect();
  second = await connect();
  const files = readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql"))
    .sort();
  for (const file of files) await migrator.query(`BEGIN;\n${up(file)}\nCOMMIT;`);
  // The fixture is committed here, so its role, which belongs to the whole server, stays out.
  const fixture = readFileSync(FIXTURE, "utf8");
  const role = "CREATE ROLE ductus_test_stranger NOLOGIN;";
  if (fixture.split("ductus_test_stranger").length !== 2 || !fixture.includes(role))
    throw new Error("the fixture uses its server-wide role otherwise than expected");
  await first.query(`BEGIN;\n${fixture.replace(role, "")}\nCOMMIT;`);
  await first.query(`BEGIN;
    INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org)
    VALUES ('jedini-test', 'Fakultet Jedini (test)', 'jedini.example', false);
    UPDATE identity.institution SET aai_home_org = 'jedini.example' WHERE id = '${FAK_A}';
    SELECT institution.appoint_institution_admin('${VESNA_ID}', 'Zahtjev vesna/2026');
    COMMIT;`);
}, 180_000);

afterAll(async () => {
  for (const client of clients) await client.end();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.end();
});

describe("two administrators write the same retention rule", () => {
  // A test that fails half-way leaves no open transaction for the next one.
  afterEach(async () => {
    await second.query("ROLLBACK");
    await first.query("ROLLBACK");
  });

  it("keeps the last one and has both in the trail, in the order they took effect", async () => {
    // The second began first; only the order of the changes may decide.
    await second.query("BEGIN");
    await second.query("SELECT 1");
    await first.query("BEGIN");
    await put(first, IVA, 5);
    const later = put(second, VESNA, 1);
    await waitUntilBlocked(second);
    await first.query("COMMIT");
    await later;
    await second.query("COMMIT");
    expect(await inForce()).toEqual([`1 Popis 1 (test) ${VESNA_ID}`]);
    expect(await trail()).toEqual([`- 5 ${IVA_ID}`, `5 1 ${VESNA_ID}`]);
  });

  it("leaves one trace when both write the same rule", async () => {
    const before = (await trail()).length;
    await first.query("BEGIN");
    await put(first, IVA, 7);
    await second.query("BEGIN");
    const later = put(second, VESNA, 7);
    await waitUntilBlocked(second);
    await first.query("COMMIT");
    await later;
    await second.query("COMMIT");
    expect(await inForce()).toEqual([`7 Popis 7 (test) ${IVA_ID}`]);
    expect(await trail(before)).toEqual([`1 7 ${IVA_ID}`]);
  });

  it("writes the second alone when the first is given up", async () => {
    const before = (await trail()).length;
    await first.query("BEGIN");
    await put(first, IVA, 9);
    await second.query("BEGIN");
    const later = put(second, VESNA, 3);
    await waitUntilBlocked(second);
    await first.query("ROLLBACK");
    await later;
    await second.query("COMMIT");
    expect(await inForce()).toEqual([`3 Popis 3 (test) ${VESNA_ID}`]);
    expect(await trail(before)).toEqual([`7 3 ${VESNA_ID}`]);
  });
});
