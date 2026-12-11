import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createWithActor } from "../../server/database/index.ts";

import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

// PIL-PRIJAVA-PROBLEMA-SRV (migration 20261222150000; Codex review on #1470):
// pgTAP runs in one transaction and cannot race the purge against a change of
// state. Here an administrator marks an expired report "resolved" and keeps
// her transaction open while the retention role purges. The purge locks the
// expired reports before it deletes their trail, so it waits, then removes the
// report with the new state row; without that lock the row commits between
// the purge's two DELETEs and the foreign key aborts the whole run. Every
// person and text is invented; random ids of one random institution, removed
// afterwards. Loopback only.
const SAFE_ADMIN_URL: string =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
requireLoopbackDatabaseUrl(
  SAFE_ADMIN_URL,
  "The problem report purge race test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(5).toString("hex");
const purgeApplication = `it_problem_purge_${suffix}`;
const admin = new pg.Pool({ connectionString: SAFE_ADMIN_URL, max: 2 });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL, max: 2 });
const withActor = createWithActor(app);

const institutionId = randomUUID();
const iva = { id: randomUUID(), token: randomBytes(32).toString("base64url") };
const ana = { id: randomUUID() };

/** An account report from Ana, sent 200 days ago; returns its reference. */
async function expiredReport(): Promise<string> {
  const reference = `PR-${randomBytes(5).toString("hex").toUpperCase()}`;
  await admin.query(
    `INSERT INTO identity.problem_report (reference, institution_id, user_id, category, description, app_version,
                                          browser_family, created_at)
     VALUES ($1, $2, $3, 'account', 'Izmisljena stara prijava.', '1.0.0', 'other', now() - interval '200 days')`,
    [reference, institutionId, ana.id],
  );
  return reference;
}

/** Waits until the purge is in PostgreSQL and blocked by another transaction. */
async function waitForBlockedPurge(timeoutMs = 5_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await admin.query<{ blocked: boolean }>(
      `SELECT EXISTS (
         SELECT 1 FROM pg_stat_activity a
          WHERE a.application_name = $1 AND a.state = 'active' AND a.wait_event_type = 'Lock'
            AND cardinality(pg_catalog.pg_blocking_pids(a.pid)) > 0
       ) AS blocked`,
      [purgeApplication],
    );
    if (result.rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("The purge did not reach PostgreSQL and wait on the change of state.");
}

/** The retention role's purge with a cut of 180 days, on its own connection. */
async function purge(): Promise<{ deleted: number | null; code: string | null }> {
  const client = new pg.Client({
    connectionString: SAFE_ADMIN_URL,
    application_name: purgeApplication,
  });
  await client.connect();
  try {
    await client.query("SET ROLE ductus_retention");
    const { rows } = await client.query<{ deleted: number }>(
      "SELECT identity.purge_problem_reports(now() - interval '180 days') AS deleted",
    );
    return { deleted: rows[0]!.deleted, code: null };
  } catch (error) {
    return { deleted: null, code: (error as { code?: string }).code ?? "no code" };
  } finally {
    await client.end();
  }
}

beforeAll(async () => {
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    institutionId,
    `it-problem-purge-${suffix}`,
  ]);
  for (const [name, id] of [
    ["iva", iva.id],
    ["ana", ana.id],
  ] as const) {
    await admin.query(
      `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        id,
        institutionId,
        `https://issuer-${suffix}.test`,
        `sub-${name}`,
        `${name}@${suffix}.example`,
      ],
    );
  }
  await admin.query("SELECT institution.appoint_institution_admin($1, $2)", [
    iva.id,
    `Izmisljeni zahtjev ${suffix}`,
  ]);
  await admin.query(
    `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
     VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
    [iva.token, iva.id, institutionId],
  );
});

afterAll(async () => {
  // As the superuser: the trail and the role history refuse DELETE to every other role.
  try {
    await admin.query("BEGIN");
    await admin.query("SET LOCAL session_replication_role = replica");
    for (const table of [
      "identity.problem_report_status_event",
      "identity.problem_report",
      "identity.session",
      "audit.teacher_role_event",
      "institution.institution_role",
      "identity.user_account",
    ]) {
      await admin.query(`DELETE FROM ${table} WHERE institution_id = $1`, [institutionId]);
    }
    await admin.query("DELETE FROM identity.institution WHERE id = $1", [institutionId]);
    await admin.query("COMMIT");
  } finally {
    await app.end();
    await admin.end();
  }
});

describe("problem report purge under a concurrent change of state", () => {
  it("waits for the change and removes the report with its new state row", async () => {
    const reference = await expiredReport();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let marked!: () => void;
    const changed = new Promise<void>((resolve) => (marked = resolve));
    const change = withActor(iva.token, async (tx) => {
      await tx.query("SELECT identity.set_problem_report_status($1, 'resolved')", [reference]);
      marked();
      await held;
    });
    await changed;
    const outcome = purge();
    await waitForBlockedPurge();
    release();
    await change;
    // The purge is global; another test's expired report would count too.
    const done = await outcome;
    expect(done.code).toBeNull();
    expect(done.deleted).toBeGreaterThanOrEqual(1);
    const left = await admin.query<{ reports: string; events: string }>(
      `SELECT (SELECT count(*) FROM identity.problem_report WHERE institution_id = $1) AS reports,
              (SELECT count(*) FROM identity.problem_report_status_event WHERE institution_id = $1) AS events`,
      [institutionId],
    );
    expect(left.rows[0]).toEqual({ reports: "0", events: "0" });
  });

  it("a change of state after the purge finds the report gone", async () => {
    const reference = await expiredReport();
    const done = await purge();
    expect(done.code).toBeNull();
    expect(done.deleted).toBeGreaterThanOrEqual(1);
    await expect(
      withActor(iva.token, (tx) =>
        tx.query("SELECT identity.set_problem_report_status($1, 'resolved')", [reference]),
      ),
    ).rejects.toMatchObject({ code: "ZD404" });
  });
});
