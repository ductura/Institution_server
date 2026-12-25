import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// RITAM-ROK-SRV (D-338), migrations 20261227496000 and 20261227498000. pgTAP runs in one transaction.
// Here two connections race a burst with everyone who can switch the recording off (the faculty, the
// teacher for the course and for the assignment), each side first: once the switch-off is confirmed, no burst enters. A database of its own, since the
// race needs committed rows. People are the invented ones of the shared fixture. Loopback only.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  ADMIN_URL,
  "The migration test runs only against a loopback database (DATABASE_URL).",
);
const MIGRATIONS = fileURLToPath(new URL("../../db/main/migrations/", import.meta.url));
const FIXTURE = new URL("../../db/main/tests/fixtures/institution.inc", import.meta.url);
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const K1 = "00000000-0000-4000-8000-0000000000c1";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const ANA_ID = "00000000-0000-4000-8000-000000000104";
const HASH = "a".repeat(64);
/** The session token of ana, the student of the fixture. */
const ANA = "D".repeat(43);
/** The session token of iva, the administrator. */
const IVA = "C".repeat(43);
/** The session token of vesna, the teacher of the course and its assignment. */
const VESNA = "A".repeat(43);

function up(file: string) {
  const text = readFileSync(`${MIGRATIONS}${file}`, "utf8");
  const down = text.indexOf("-- migrate:down");
  if (!text.includes("-- migrate:up") || down < 0)
    throw new Error(`${file} is not a dbmate migration`);
  return text.slice(0, down);
}

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
const name = `ductus_rhythm_unit_${randomBytes(6).toString("hex")}`;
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

const bursts = async () =>
  (await first.query<{ n: number }>("SELECT count(*)::int AS n FROM evidence.input_rhythm"))
    .rows[0]!.n;
/** One burst as the web role records it, inside the open transaction of `client`. */
async function burst(client: pg.Client) {
  await client.query("SELECT set_config('app.session_token', $1, true)", [ANA]);
  await client.query("SET LOCAL ROLE ductus_app");
  return (
    await client.query<{ recorded: boolean }>(
      "SELECT app.input_rhythm_record('doc-r', ARRAY[120, 80]) AS recorded",
    )
  ).rows[0]!.recorded;
}
/** One call as the web role, inside the open transaction of `client`. */
async function call(client: pg.Client, token: string, sql: string) {
  await client.query("SELECT set_config('app.session_token', $1, true)", [token]);
  await client.query("SET LOCAL ROLE ductus_app");
  await client.query(sql);
}
/** Everyone who can stop the recording, each on their own level. */
const SWITCHES = [
  {
    who: "the faculty",
    on: [[IVA, "SELECT institution.admin_switch_rhythm_unit('jedini-test', true)"]],
    off: [IVA, "SELECT institution.admin_switch_rhythm_unit('jedini-test', false)"],
  },
  {
    who: "the teacher for the course",
    on: [[VESNA, `SELECT * FROM app.input_rhythm_course_switch('${K1}', true)`]],
    off: [VESNA, `SELECT * FROM app.input_rhythm_course_switch('${K1}', false)`],
  },
  {
    who: "the teacher for the assignment",
    on: [[VESNA, `SELECT * FROM app.input_rhythm_switch('${Z1}', true)`]],
    off: [VESNA, `SELECT * FROM app.input_rhythm_switch('${Z1}', false)`],
  },
  {
    who: "the teacher, giving the assignment back to a course that is off,",
    on: [
      [VESNA, `SELECT * FROM app.input_rhythm_course_switch('${K1}', false)`],
      [VESNA, `SELECT * FROM app.input_rhythm_switch('${Z1}', true)`],
    ],
    off: [VESNA, `SELECT * FROM app.input_rhythm_switch_clear('${Z1}')`],
  },
] as const;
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
  // One faculty, and the work of ana, with no row that points to its document.
  await first.query(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO institution.faculty_unit (id, name, home_org, shares_home_org)
    VALUES ('jedini-test', 'Fakultet Jedini (test)', 'jedini.example', false);
    UPDATE identity.institution SET aai_home_org = 'jedini.example' WHERE id = '${FAK_A}';
    UPDATE institution.course SET unit_id = 'jedini-test' WHERE institution_id = '${FAK_A}';
    INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
    SELECT 'project-r', '${FAK_A}', '${Z1}', '${ANA_ID}';
    INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
    SELECT 'doc-r', '${FAK_A}', 'project-r', '${ANA_ID}', '${HASH}';
    COMMIT;`);
}, 180_000);

afterAll(async () => {
  for (const client of clients) await client.end();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.end();
});

describe.each(SWITCHES)("$who switches the rhythm of typing off", ({ on, off }) => {
  const stop = (client: pg.Client) => call(client, off[0], off[1]);
  let before = 0;
  beforeEach(async () => {
    await first.query("BEGIN");
    for (const [token, sql] of on) await call(first, token, sql);
    await first.query("COMMIT");
    before = await bursts();
  });
  // A test that fails half-way leaves no open transaction for the next one, and it is on again
  // for the next level.
  afterEach(async () => {
    await second.query("ROLLBACK");
    await first.query("ROLLBACK; BEGIN");
    for (const [token, sql] of on) await call(first, token, sql);
    await first.query("COMMIT");
  });

  it("a burst that waits for the switch-off is not recorded", async () => {
    await first.query("BEGIN");
    await stop(first);
    await second.query("BEGIN");
    const late = burst(second);
    await waitUntilBlocked(second);
    await first.query("COMMIT");
    expect(await late).toBe(false);
    await second.query("COMMIT");
    expect(await bursts()).toBe(before);
  });

  it("a burst that waits for a switch-off that is given up is recorded", async () => {
    await first.query("BEGIN");
    await stop(first);
    await second.query("BEGIN");
    const waiting = burst(second);
    await waitUntilBlocked(second);
    await first.query("ROLLBACK");
    expect(await waiting).toBe(true);
    await second.query("COMMIT");
    expect(await bursts()).toBe(before + 1);
  });

  it("the switch-off waits for a burst already on its way, and none enters after it", async () => {
    await second.query("BEGIN");
    expect(await burst(second)).toBe(true);
    await first.query("BEGIN");
    const switching = stop(first);
    await waitUntilBlocked(first);
    await second.query("COMMIT");
    await switching;
    await first.query("COMMIT");
    expect(await bursts()).toBe(before + 1);
    await second.query("BEGIN");
    expect(await burst(second)).toBe(false);
    await second.query("COMMIT");
    expect(await bursts()).toBe(before + 1);
  });
});
