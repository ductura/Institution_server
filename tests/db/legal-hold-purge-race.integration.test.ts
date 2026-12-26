import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";

import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from "vitest";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// R-152. The scheduled sweep visits every orphan, so run it only in a fresh
// database. As in 419-voice-comment.sql, the document is already gone, but
// the review and recording remain subject to a hold on any of the three subjects.
const url = requireLoopbackDatabaseUrl(
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura",
  "The hold race needs a loopback database.",
);

const admin = new pg.Client({ connectionString: url });
const name = `ductus_hold_${randomBytes(6).toString("hex")}`;
const target = new URL("/" + name, url);
const template = name + "_base";
let holder: pg.Client;
let retention: pg.Client;
const purge = "SELECT collaboration.purge_orphan_work_data()::int AS removed";

beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${template} OWNER ductus_migrator`);

  const migrator = new pg.Client({
    connectionString: new URL("/" + template, url).href,
    options: "-c role=ductus_migrator",
  });
  await migrator.connect();
  try {
    const migrations = new URL("../../db/main/migrations/", import.meta.url);
    for (const file of readdirSync(migrations)
      .filter((f) => f.endsWith(".sql"))
      .sort()) {
      const sql = readFileSync(new URL(file, migrations), "utf8");
      const down = sql.indexOf("-- migrate:down");
      if (down < 0 || !sql.includes("-- migrate:up")) throw new Error(file);
      await migrator.query(`BEGIN;\n${sql.slice(0, down)}\nCOMMIT;`);
    }
  } finally {
    await migrator.end();
  }
}, 180_000);

afterAll(async () => {
  await admin.query(`DROP DATABASE IF EXISTS ${template} WITH (FORCE)`);
  await admin.end();
});

beforeEach(async () => {
  await admin.query(`CREATE DATABASE ${name} TEMPLATE ${template} OWNER ductus_migrator`);
  holder = new pg.Client({ connectionString: target.href });
  retention = new pg.Client({ connectionString: target.href });
  await holder.connect();
  await retention.connect();
  await retention.query("SET ROLE ductus_retention");
  // No pgTAP assertions here, and a committed fixture must not create cluster roles.
  const fixture = readFileSync(
    new URL("../../db/main/tests/fixtures/institution.inc", import.meta.url),
    "utf8",
  )
    .replace("CREATE ROLE ductus_test_stranger NOLOGIN;", "")
    .replace("CREATE EXTENSION IF NOT EXISTS pgtap;", "");
  await holder.query(`BEGIN;
    ${fixture}
    INSERT INTO collaboration.work_review (institution_id, document_id, teacher_id, assignment_id, owner_id, reviewed_revision)
      VALUES (pg_temp.id('fak_a'), 'doc-gone', pg_temp.id('vesna'), pg_temp.id('z1'), pg_temp.id('ana'), 1);
    SET LOCAL ROLE ductus_identity;
    INSERT INTO collaboration.voice_comment
      (institution_id, document_id, assignment_id, owner_id, author_id, anchor, audio, media_type, duration_ms, sha256)
      SELECT pg_temp.id('fak_a'), 'doc-gone', pg_temp.id('z1'), pg_temp.id('ana'), pg_temp.id('vesna'),
        '{"nodeId":"0f0e0d0c-0b0a-4000-8000-000000000001","quote":"x","prefix":"","suffix":"","startHint":0,"endHint":1}',
        audio, 'audio/webm', 1000, sha256(audio)
      FROM (SELECT decode('1a45dfa3' || repeat('ab', 16), 'hex') AS audio) sample;
    COMMIT;`);
});

afterEach(async () => {
  await holder.end();
  await retention.end();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
});

// Check the actual blocker before committing. A fast error or a missing
// lock must not pass just because the two operations ran in the right order.
async function afterBlock<Row extends pg.QueryResultRow>(
  first: pg.Client,
  second: pg.Client,
  sql: string,
) {
  const pid = (await second.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
  const waiting = second.query<Row>(sql);
  const settled = Promise.allSettled([waiting]);
  try {
    await expect
      .poll(
        async () => {
          const result = await first.query<{ blocked: boolean }>(
            "SELECT pg_backend_pid() = ANY(pg_blocking_pids($1)) AS blocked",
            [pid],
          );
          return result.rows[0]!.blocked;
        },
        { timeout: 5000 },
      )
      .toBe(true);
    await first.query("COMMIT");
  } catch (error) {
    await first.query("ROLLBACK");
    await settled;
    throw error;
  }
  return waiting;
}

it.each(["student", "assignment", "work"])(
  "preserves the review and audio when the %s hold commits first",
  async (subject) => {
    await holder.query("BEGIN");
    // Force the interleaving even if the sweep does not lock the hold itself.
    await holder.query(
      "SELECT 1 FROM collaboration.work_review WHERE document_id = 'doc-gone' FOR UPDATE",
    );
    // 245-retention-orphan-work-data-all.sql: the public API will not accept
    // a work that is already gone. Exercise that storage path as its owner.
    if (subject === "work") {
      await holder.query("SET LOCAL ROLE ductus_evidence");
      await holder.query(`INSERT INTO evidence.legal_hold
      (institution_id, subject_type, subject_id, case_reference, placed_by)
      VALUES (pg_temp.id('fak_a'), 'work', 'doc-gone', 'Predmet 152/2026', pg_temp.id('iva'))`);
    } else {
      await holder.query("SET LOCAL ROLE ductus_app");
      await holder.query("SELECT set_config('app.session_token', repeat('C', 43), true)");
      await holder.query(
        "SELECT app.place_legal_hold($1, pg_temp.id($2)::text, 'Predmet 152/2026')",
        [subject, subject === "student" ? "ana" : "z1"],
      );
    }
    const removed = (await afterBlock<{ removed: number }>(holder, retention, purge)).rows[0]!
      .removed;
    const state = await holder.query(
      `SELECT
    (SELECT count(*)::int FROM evidence.legal_hold WHERE subject_type = $1 AND released_at IS NULL) AS holds,
    (SELECT count(*)::int FROM collaboration.work_review WHERE document_id = 'doc-gone') AS reviews,
    (SELECT count(*)::int FROM collaboration.voice_comment WHERE document_id = 'doc-gone') AS recordings`,
      [subject],
    );
    expect({ removed, ...state.rows[0] }).toEqual({
      removed: 0,
      holds: 1,
      reviews: 1,
      recordings: 1,
    });
  },
);

it.each(["REPEATABLE READ", "SERIALIZABLE"])("refuses a stale snapshot at %s", async (level) => {
  await retention.query(`BEGIN ISOLATION LEVEL ${level}`);
  await expect(retention.query(purge)).rejects.toMatchObject({ code: "ZD500" });
  await retention.query("ROLLBACK");
  expect((await retention.query(purge)).rows).toEqual([{ removed: 2 }]);
});

it("removes both unheld rows without waiting for another institution's hold", async () => {
  await holder.query("BEGIN");
  await holder.query("SET LOCAL ROLE ductus_app");
  await holder.query("SELECT set_config('app.session_token', repeat('H', 43), true)");
  await holder.query(
    "SELECT app.place_legal_hold('student', pg_temp.id('tomo')::text, 'Predmet 152/2026')",
  );
  await retention.query("SET lock_timeout = '2s'");
  expect((await retention.query(purge)).rows).toEqual([{ removed: 2 }]);
  await holder.query("ROLLBACK");
  expect((await retention.query(purge)).rows).toEqual([{ removed: 0 }]);
});

const placeWithKey = `SELECT app.place_legal_hold_with_key(
  '00000000-0000-4000-8000-000000000152', 'student', pg_temp.id('ana')::text, 'Predmet 152/2026') AS id`;

async function beginPlacement() {
  await holder.query("BEGIN");
  // A blocking advisory lock would hit 57014, never the expected 55P03.
  await holder.query("SET LOCAL statement_timeout = '3s'");
  await holder.query("SET LOCAL ROLE ductus_app");
  await holder.query("SELECT set_config('app.session_token', repeat('C', 43), true)");
}

it.each([false, true])(
  "refuses a hold during a sweep and rechecks the same key on retry (admin expired: %s)",
  async (expired) => {
    await retention.query("BEGIN");
    expect((await retention.query(purge)).rows).toEqual([{ removed: 2 }]);
    await beginPlacement();
    await expect(holder.query(placeWithKey)).rejects.toMatchObject({ code: "55P03" });
    await holder.query("ROLLBACK");
    expect((await holder.query("SELECT id FROM evidence.legal_hold")).rows).toEqual([]);

    // A different institution without an orphan is free to place a hold during the sweep.
    await holder.query("BEGIN");
    await holder.query("SET LOCAL ROLE ductus_app");
    await holder.query("SELECT set_config('app.session_token', repeat('H', 43), true)");
    await holder.query(
      "SELECT app.place_legal_hold('student', pg_temp.id('tomo')::text, 'Predmet 153/2026')",
    );
    await holder.query("ROLLBACK");
    await retention.query("COMMIT");

    if (expired) {
      // As in 395-role-in-force.sql, keep another permanent admin and lapse the first.
      await holder.query(`
        SELECT institution.appoint_institution_admin(pg_temp.id('marko'), 'Zahtjev marko/2026');
        UPDATE institution.institution_role
           SET confirmed_at = now() - interval '2 days', expires_at = now() - interval '1 day'
         WHERE user_id = pg_temp.id('iva') AND role = 'admin';`);
    }
    await beginPlacement();
    if (expired) {
      await expect(holder.query(placeWithKey)).rejects.toMatchObject({ code: "ZD403" });
      await holder.query("ROLLBACK");
      expect((await holder.query("SELECT id FROM evidence.legal_hold")).rows).toEqual([]);
      return;
    }
    const placed = await holder.query<{ id: string }>(placeWithKey);
    await holder.query("RESET ROLE");
    expect(
      (await holder.query("SELECT id, placed_at = now() AS fresh FROM evidence.legal_hold")).rows,
    ).toEqual([{ id: placed.rows[0]!.id, fresh: true }]);
    await holder.query("COMMIT");
    await beginPlacement();
    expect((await holder.query(placeWithKey)).rows).toEqual(placed.rows);
    await holder.query("COMMIT");
  },
);
