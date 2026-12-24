import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// FAK-10-SRV, part 1 (attack plan Ductus#2086, 4.5 and 4.6), migration 20261227540000. pgTAP runs in one
// transaction. Here two administrators publish the record of the same faculty at the same time, both
// from the version they saw: one version is written and the other request is a conflict. And a version
// of an assignment published at the same time as a record is bound to one version that exists. A
// database of its own, since the race needs committed rows. People are the invented ones of the shared
// fixture. Loopback only.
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
const name = `ductus_ai_record_${randomBytes(6).toString("hex")}`;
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

/** A record with one sentence. */
const says = (text: string) => ({
  documents: [
    { name: "Smjernice (test)", body: null, dated: null, url: "https://jedini.example/a.pdf" },
  ],
  items: [
    {
      topic: "allowed",
      applies: "all",
      force: "required",
      quote: false,
      level: null,
      heading: null,
      text,
      document: 0,
      place: "t. 1",
    },
  ],
});
/** Publishes `text` over the version `expected`; the result is the version or the refusal. */
async function publish(client: pg.Client, token: string, expected: number, text: string) {
  await client.query("SELECT set_config('app.session_token', $1, true)", [token]);
  await client.query("SET LOCAL ROLE ductus_app");
  return client
    .query<{ version: number }>(
      "SELECT institution.admin_publish_faculty_ai_record('jedini-test', $1, $2) AS version",
      [expected, says(text)],
    )
    .then(
      ({ rows }) => rows[0]!.version,
      (error: { code?: string }) => error.code,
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
const versions = async () =>
  (
    await first.query<{ version: string }>(
      `SELECT concat_ws(' ', r.version_no, r.content #>> '{items,0,text}', r.published_by,
              (SELECT count(*) FROM institution.faculty_ai_record_check k WHERE k.record_id = r.id)) AS version
         FROM institution.faculty_ai_record r ORDER BY r.version_no`,
    )
  ).rows.map((row) => row.version);
/** The next version of the assignment, as the server's own functions insert it. */
const nextAssignmentVersion = (client: pg.Client) =>
  client.query(
    `INSERT INTO institution.assignment_version (assignment_id, version_no, title, instructions, work_type, opens_at, due_at,
                                                 ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
     SELECT v.assignment_id, v.version_no + 1, v.title, v.instructions, v.work_type, v.opens_at, v.due_at, v.ai_policy,
            v.ai_purposes, v.evidence_profile, v.import_allowed, v.created_by
       FROM institution.assignment_version v JOIN institution.assignment a ON a.id = v.assignment_id
       JOIN institution.course c ON c.id = a.course_id AND c.unit_id = 'jedini-test'
      ORDER BY v.version_no DESC LIMIT 1`,
  );
const boundTo = async () =>
  (
    await second.query<{ version: number | null }>(
      `SELECT r.version_no AS version FROM institution.assignment_version v
         JOIN institution.assignment a ON a.id = v.assignment_id
         JOIN institution.course c ON c.id = a.course_id AND c.unit_id = 'jedini-test'
         LEFT JOIN institution.faculty_ai_record r ON r.id = v.faculty_ai_record_id
        ORDER BY v.version_no DESC LIMIT 1`,
    )
  ).rows[0]!.version;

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
    UPDATE institution.course SET unit_id = 'jedini-test' WHERE institution_id = '${FAK_A}' AND name = 'K1';
    SELECT institution.appoint_institution_admin('${VESNA_ID}', 'Zahtjev vesna/2026');
    COMMIT;`);
}, 180_000);

afterAll(async () => {
  for (const client of clients) await client.end();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.end();
});

describe("the record of a faculty about AI, written at the same time", () => {
  // A test that fails half-way leaves no open transaction for the next one.
  afterEach(async () => {
    await second.query("ROLLBACK");
    await first.query("ROLLBACK");
  });

  it("keeps the first administrator's version and refuses the other's", async () => {
    await first.query("BEGIN");
    expect(await publish(first, IVA, 0, "A")).toBe(1);
    await second.query("BEGIN");
    const later = publish(second, VESNA, 0, "B");
    await waitUntilBlocked(second);
    await first.query("COMMIT");
    expect(await later).toBe("ZD409");
    await second.query("ROLLBACK");
    expect(await versions()).toEqual([`1 A ${IVA_ID} 1`]);
  });

  it("writes the second when the first is given up", async () => {
    await first.query("BEGIN");
    expect(await publish(first, IVA, 1, "C")).toBe(2);
    await second.query("BEGIN");
    const later = publish(second, VESNA, 1, "D");
    await waitUntilBlocked(second);
    await first.query("ROLLBACK");
    expect(await later).toBe(2);
    await second.query("COMMIT");
    expect(await versions()).toEqual([`1 A ${IVA_ID} 1`, `2 D ${VESNA_ID} 1`]);
  });

  it("binds an assignment to the record that is published when it is written, in either order", async () => {
    await first.query("BEGIN");
    expect(await publish(first, IVA, 2, "E")).toBe(3);
    await nextAssignmentVersion(second);
    expect(await boundTo()).toBe(2);
    await first.query("COMMIT");
    expect(await boundTo()).toBe(2);
    await second.query("BEGIN");
    await nextAssignmentVersion(second);
    await first.query("BEGIN");
    expect(await publish(first, IVA, 3, "F")).toBe(4);
    await first.query("COMMIT");
    await second.query("COMMIT");
    expect(await boundTo()).toBe(3);
  });
});
