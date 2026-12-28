import { createHash, randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";

import { createWithActor } from "../index.ts";

// R-139: two tabs confirm two different imports prepared over one revision, on real connections. pgTAP
// runs in one transaction and cannot hold two open, so here an open save of the text stops all of them
// at the document and lets them go at once. Exactly one import is confirmed and nothing deadlocks.
// Loopback only; random synthetic rows, removed afterwards. Everything here is invented.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
if (!["127.0.0.1", "localhost", "[::1]"].includes(new URL(ADMIN_URL).hostname))
  throw new Error("The import race test runs only against a loopback database (DATABASE_URL).");
const suffix = randomBytes(5).toString("hex");
// The login exists only while this file runs.
const login = `it_import_race_${suffix}`;
const password = randomBytes(24).toString("hex");
const appUrl = new URL(ADMIN_URL);
appUrl.username = login;
appUrl.password = password;
const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const app = new pg.Pool({ connectionString: appUrl.href, max: 4, application_name: login });
const withActor = createWithActor(app);

const faculty = randomUUID();
const course = randomUUID();
const assignment = randomUUID();
const student = { id: randomUUID(), token: randomBytes(32).toString("base64url") };
const document = `uvoz-${suffix}`;
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

function importOf(id = randomUUID() as string) {
  const manifest = `{"contentSha256":"${"2".repeat(64)}","documentId":"${document}","fileFormat":"docx","importId":"${id}","importKind":"file-upload","manifestSchema":"ductus-import-manifest-v1","rawByteLength":48213,"rawSha256":"${"1".repeat(64)}","traces":[]}`;
  return { id, manifest, hash: sha256(manifest) };
}
type Import = ReturnType<typeof importOf>;
const ask = async (sql: string, values: unknown[]) => {
  const { rows } = await withActor(student.token, (tx) =>
    tx.query<{ outcome: string }>(sql, values),
  );
  return rows[0]?.outcome;
};
const prepare = (i: Import) =>
  ask("SELECT outcome FROM collaboration.prepare_import_once($1, $2, $3, $4, NULL)", [
    document,
    i.id,
    i.manifest,
    i.hash,
  ]);
const confirm = (i: Import) =>
  ask("SELECT outcome FROM collaboration.confirm_import($1, $2, $3)", [document, i.id, i.hash]);

async function waitForBlocked(count: number, timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { rows } = await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE application_name = $1 AND state = 'active' AND cardinality(pg_blocking_pids(pid)) > 0`,
      [login],
    );
    if (rows[0]?.n === count) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`${count} calls did not wait on the open transaction.`);
}

beforeAll(async () => {
  const role = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_app', $1::text, $2::text) AS ddl",
    [login, password],
  );
  await admin.query(role.rows[0]!.ddl);
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    faculty,
    `import-race-${suffix}`,
  ]);
  await admin.query(
    "INSERT INTO institution.institution_settings (institution_id, display_name) VALUES ($1, 'Izmisljeni fakultet uvoza')",
    [faculty],
  );
  await admin.query(
    `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
     VALUES ($1, $2, 'https://issuer.example', $3, $4)`,
    [student.id, faculty, suffix, `${suffix}@import-race.example`],
  );
  await admin.query(
    "INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at) VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now()+interval '1 hour')",
    [student.token, student.id, faculty],
  );
  await admin.query(
    `INSERT INTO institution.course (id, institution_id, name, academic_year, ai_policy, created_by)
     VALUES ($1, $2, 'Izmisljeni kolegij uvoza', '2026/2027', 'partially_allowed', $3)`,
    [course, faculty, student.id],
  );
  await admin.query(
    "INSERT INTO institution.course_member (course_id, institution_id, user_id, role) VALUES ($1, $2, $3, 'student')",
    [course, faculty, student.id],
  );
  // One statement: an assignment and its current version refer to each other.
  await admin.query(
    `WITH created AS (
       INSERT INTO institution.assignment (id, course_id, institution_id, current_version, created_by)
       VALUES ($1, $2, $3, 1, $4))
     INSERT INTO institution.assignment_version
       (assignment_id, institution_id, version_no, title, instructions, work_type, opens_at, due_at,
        ai_policy, ai_purposes, evidence_profile, import_allowed, created_by)
     VALUES ($1, $3, 1, 'Izmisljeni zadatak', 'Izmisljene upute.', 'essay', now() - interval '1 day',
             now() + interval '1 day', 'partially_allowed', ARRAY[]::text[], 'basic', true, $4)`,
    [assignment, course, faculty, student.id],
  );
  await admin.query(
    "INSERT INTO evidence.domain (institution_id, region) VALUES ($1, 'eu-central-1')",
    [faculty],
  );
  await admin.query(
    `WITH text AS (SELECT encode(sha256(convert_to('Prvi odlomak.', 'UTF8')), 'hex') AS hash),
     project AS (INSERT INTO evidence.project (id, institution_id, assignment_id, principal_id)
                 VALUES ($1, $2, $3, $4)),
     document AS (INSERT INTO evidence.document (id, institution_id, project_id, principal_id, current_content_hash)
                  SELECT $1, $2, $1, $4, hash FROM text)
     INSERT INTO evidence.document_revision (document_id, institution_id, revision, principal_id, content_hash)
     SELECT $1, $2, 0, $4, hash FROM text`,
    [document, faculty, assignment, student.id],
  );
});

afterAll(async () => {
  await app.end();
  // The records are append-only; only a replica session removes this faculty's own.
  const cleaner = await admin.connect();
  try {
    await cleaner.query("BEGIN");
    await cleaner.query("SET LOCAL session_replication_role = replica");
    const tables = await cleaner.query<{ name: string }>(
      `SELECT format('%I.%I', c.table_schema, c.table_name) AS name
         FROM information_schema.columns c
         JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.column_name = 'institution_id' AND c.data_type = 'uuid' AND t.table_type = 'BASE TABLE'
          AND c.table_schema IN ('institution', 'identity', 'evidence', 'audit', 'collaboration')`,
    );
    for (const { name } of tables.rows)
      await cleaner.query(`DELETE FROM ${name} WHERE institution_id = $1`, [faculty]);
    await cleaner.query("DELETE FROM identity.institution WHERE id = $1", [faculty]);
    await cleaner.query("COMMIT");
  } finally {
    cleaner.release();
  }
  await admin.query(`DROP ROLE IF EXISTS ${login}`);
  await admin.end();
});

it("confirms one of two imports reviewed over one revision, and the one reviewed afterwards", async () => {
  const pair = [importOf(), importOf()];
  for (const one of pair) expect(await prepare(one)).toBe("prepared");
  const third = importOf();
  const saving = await admin.connect();
  let answers: Promise<(string | undefined)[]>;
  try {
    await saving.query("BEGIN");
    await saving.query("SELECT 1 FROM evidence.document WHERE id = $1 FOR UPDATE", [document]);
    // Queue both confirmations before the next preparation. All three statements start
    // before the winner can take its timestamp, so statement_timestamp() would be stale.
    await saving.query("SELECT collaboration.lock_import_order($1)", [document]);
    const confirmations = pair.map(confirm);
    for (const pending of confirmations) pending.catch(() => undefined);
    await waitForBlocked(2);
    answers = Promise.all([...confirmations, prepare(third)]);
    // Held here in case the wait fails first; the assertion below still reads it.
    answers.catch(() => undefined);
    await waitForBlocked(3);
  } finally {
    await saving.query("ROLLBACK");
    saving.release();
  }
  const [first, second, prepared] = await answers;
  expect([first, second].sort()).toEqual(["REVISION_CHANGED", "confirmed"]);
  expect(prepared).toBe("prepared");
  // The answer lost on the way is asked for again, and says the same.
  const winner = pair[first === "confirmed" ? 0 : 1]!;
  const loser = pair[first === "confirmed" ? 1 : 0]!;
  expect(await confirm(winner)).toBe("already-confirmed");
  expect(await prepare(loser)).toBe("prepared");
  expect(await confirm(loser)).toBe("REVISION_CHANGED");
  const persisted = await admin.query(
    "SELECT import_id AS id FROM collaboration.import_confirmation WHERE document_id = $1",
    [document],
  );
  expect(persisted.rows).toEqual([{ id: winner.id }]);
  // Compare in PostgreSQL to retain microsecond precision.
  const order = await admin.query(
    `SELECT e.prepared_at > c.confirmed_at AS later
       FROM collaboration.import_event e JOIN collaboration.import_confirmation c USING (document_id)
      WHERE e.import_id = $1 AND c.import_id = $2`,
    [third.id, winner.id],
  );
  expect(order.rows).toEqual([{ later: true }]);
  expect(await confirm(third)).toBe("confirmed");
  // The text of the confirmed import never reached the work; choosing the file again still works.
  const again = importOf();
  expect(await prepare(again)).toBe("prepared");
  expect(await confirm(again)).toBe("confirmed");
});
