import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// RITAM-ROK-SRV, part A (D-338). pgTAP (db/main/tests/276) sees the finished schema in one
// transaction. Here a database of its own is migrated up to the one before 20261227495000 and
// holds bursts with a date of deletion: the migration deletes none of them. Then two connections
// race a burst with the deletion of its work, each side first: no burst outlives the work.
// People are the invented ones of the shared fixture. Loopback only.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  ADMIN_URL,
  "The migration test runs only against a loopback database (DATABASE_URL).",
);
const MIGRATIONS = fileURLToPath(new URL("../../db/main/migrations/", import.meta.url));
const FIXTURE = new URL("../../db/main/tests/fixtures/institution.inc", import.meta.url);
const TARGET = "20261227495000_rhythm_with_the_work.sql";
const FAK_A = "00000000-0000-4000-8000-00000000000a";
const Z1 = "00000000-0000-4000-8000-0000000000a1";
const ANA_ID = "00000000-0000-4000-8000-000000000104";
const HASH = "a".repeat(64);
/** The session token of ana, the student of the fixture. */
const ANA = "D".repeat(43);

function section(file: string, part: "up" | "down") {
  const text = readFileSync(`${MIGRATIONS}${file}`, "utf8");
  const down = text.indexOf("-- migrate:down");
  if (!text.includes("-- migrate:up") || down < 0)
    throw new Error(`${file} is not a dbmate migration`);
  return part === "up" ? text.slice(0, down) : text.slice(down);
}

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
const name = `ductus_rhythm_${randomBytes(6).toString("hex")}`;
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
/** Every function and trigger that speaks of the rhythm, with its text and its privileges. */
let before: string[] = [];
const catalogue = async () =>
  (
    await first.query<{ line: string }>(
      `SELECT pg_get_functiondef(p.oid) || p.proowner::regrole || p.proacl::text AS line
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('app', 'evidence') AND p.proname ~ 'rhythm'
       UNION ALL SELECT pg_get_triggerdef(t.oid) FROM pg_trigger t WHERE NOT t.tgisinternal AND t.tgname ~ 'rhythm'
       UNION ALL SELECT indexdef FROM pg_indexes WHERE schemaname = 'evidence' AND tablename = 'input_rhythm'
       UNION ALL SELECT 'problem ' || problem || subject FROM evidence.owner_separation_problems()
        WHERE problem LIKE 'trigger%'
       ORDER BY 1`,
    )
  ).rows.map(({ line }) => line);
/** The work of ana, with no row that points to its document. */
async function writeWork() {
  await first.query(`BEGIN; SET LOCAL session_replication_role = replica;
    INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
    SELECT 'project-r', '${FAK_A}', '${Z1}', '${ANA_ID}' ON CONFLICT DO NOTHING;
    INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
    SELECT 'doc-r', '${FAK_A}', 'project-r', '${ANA_ID}', '${HASH}';
    COMMIT;`);
}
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
  const earlier = readdirSync(MIGRATIONS)
    .filter((file) => file.endsWith(".sql") && file < TARGET)
    .sort();
  for (const file of earlier) await migrator.query(`BEGIN;\n${section(file, "up")}\nCOMMIT;`);
  // The fixture is committed here, so its role, which belongs to the whole server, stays out.
  const fixture = readFileSync(FIXTURE, "utf8");
  const role = "CREATE ROLE ductus_test_stranger NOLOGIN;";
  if (fixture.split("ductus_test_stranger").length !== 2 || !fixture.includes(role))
    throw new Error("the fixture uses its server-wide role otherwise than expected");
  await first.query(`BEGIN;\n${fixture.replace(role, "")}\nCOMMIT;`);
}, 180_000);

afterAll(async () => {
  for (const client of clients) await client.end();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.end();
});

describe("the rhythm of typing is kept with the work", () => {
  it("the migration deletes no burst, whatever date it had", async () => {
    await writeWork();
    await first.query(`INSERT INTO evidence.input_rhythm
        (institution_id, assignment_id, student_id, gaps_ms, recorded_at, delete_after)
      SELECT '${FAK_A}', '${Z1}', '${ANA_ID}', ARRAY[1, 2],
             now() - interval '2 years', d
        FROM unnest(ARRAY[now() - interval '1 year', now() + interval '30 days', NULL]) AS d`);
    before = await catalogue();
    await migrator.query(`BEGIN;\n${section(TARGET, "up")}\nCOMMIT;`);
    expect(await bursts()).toBe(3);
  });

  it("a burst that waits for the deletion of its work is not recorded", async () => {
    await first.query("BEGIN");
    await first.query("DELETE FROM evidence.document WHERE id = 'doc-r'");
    await second.query("BEGIN");
    const late = burst(second);
    await waitUntilBlocked(second);
    await first.query("COMMIT");
    expect(await late).toBe(false);
    await second.query("COMMIT");
    expect(await bursts()).toBe(0);
  });

  it("a deletion that waits for a burst takes it too", async () => {
    await writeWork();
    await second.query("BEGIN");
    expect(await burst(second)).toBe(true);
    await first.query("BEGIN");
    const deletion = first.query("DELETE FROM evidence.document WHERE id = 'doc-r'");
    await waitUntilBlocked(first);
    await second.query("COMMIT");
    await deletion;
    await first.query("COMMIT");
    expect(await bursts()).toBe(0);
  });

  it("its down section brings the earlier rule back as it was", async () => {
    await migrator.query(`BEGIN;\n${section(TARGET, "down")}\nCOMMIT;`);
    expect(await catalogue()).toEqual(before);
  });
});
