import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createFacultyExamTermProposals,
  createWithActor,
  type WithActor,
} from "../../server/database/index.ts";

// SRV-ROK-PRIJEDLOZI (review r4794496452 on #1265): confirming a written window
// locks its standing period FOR SHARE. withdraw_faculty_exam_term takes no
// advisory lock, so without that lock a confirm that read the period before a
// concurrent withdrawal committed went on to add_faculty_exam_term_v2, whose
// guard_exam_term_parent then found no parent: a 404 for a proposal that
// exists. pgTAP runs in one connection; this test holds two app connections
// open at once and fixes the order: the withdrawal keeps its transaction open,
// the confirm must wait on the period row (seen in pg_stat_activity), and only
// then does the withdrawal commit. The answer is the contract's 409 (ZD409),
// and the proposal stays pending. Every institution, person, link and token
// is random and synthetic.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const APP_URL = process.env.APP_DATABASE_URL ?? "";
const SOURCE = "https://fakultet.example.invalid/akademski-kalendar.pdf";

const suffix = randomBytes(4).toString("hex");
const institution = randomUUID();
const administrator = randomUUID();
const token = randomBytes(32).toString("base64url");

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 1 });
const app = new pg.Pool({ connectionString: APP_URL, max: 3 });
const withActor: WithActor = createWithActor(app);
const proposals = createFacultyExamTermProposals(withActor);

/** Opens a READ COMMITTED transaction as the administrator. */
async function begin(): Promise<pg.PoolClient> {
  const client = await app.connect();
  await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
  await client.query("SELECT pg_catalog.set_config('app.session_token', $1, true)", [token]);
  return client;
}

/** Waits until the backend `pid` is blocked on a lock; fails after 10 s. */
async function waitUntilBlocked(pid: number): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const { rows } = await admin.query<{ waiting: boolean }>(
      "SELECT coalesce(wait_event_type = 'Lock', false) AS waiting FROM pg_catalog.pg_stat_activity WHERE pid = $1",
      [pid],
    );
    if (rows[0]?.waiting) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`backend ${pid} never waited on a lock`);
}

const pidOf = async (client: pg.PoolClient) =>
  (await client.query<{ pid: number }>("SELECT pg_catalog.pg_backend_pid() AS pid")).rows[0]!.pid;

const period = {
  name: "Zimski ispitni rok",
  startsOn: "2027-02-01",
  endsOn: "2027-02-26",
  kind: "regular",
  granularity: "period",
  parent: null,
  scopeNote: null,
  sourceUrl: SOURCE,
  sourceSha256: "3b".repeat(32),
  fetchedAt: "2026-12-01T08:00:00.000Z",
} as const;
const written = {
  ...period,
  name: "Zimski ispitni rok – pisani dio, 1. termin",
  endsOn: "2027-02-05",
  granularity: "written_window",
  parent: { name: period.name, startsOn: period.startsOn },
} as const;

beforeAll(async () => {
  await admin.query("INSERT INTO identity.institution (id, slug) VALUES ($1, $2)", [
    institution,
    `it-rokp-${suffix}`,
  ]);
  await admin.query(
    `INSERT INTO identity.user_account (id, institution_id, oidc_issuer, oidc_subject, hr_edu_person_unique_id)
     VALUES ($1, $2, $3, 'sub-admin', $4)`,
    [
      administrator,
      institution,
      `https://issuer-${suffix}.test`,
      `admin@it-rokp-${suffix}.example`,
    ],
  );
  await admin.query(
    `INSERT INTO identity.session (token_hash, user_id, institution_id, expires_at)
     VALUES (sha256(convert_to($1, 'UTF8')), $2, $3, now() + interval '1 hour')`,
    [token, administrator, institution],
  );
  // The administrator only through the operator procedure, on an invented request.
  await admin.query("SELECT institution.appoint_institution_admin($1, $2)", [
    administrator,
    "Zahtjev T/2026",
  ]);
});

afterAll(async () => {
  // The audit tables are append-only even for the superuser, so this file's
  // rows go with the triggers off, in one transaction.
  try {
    await admin.query("BEGIN");
    await admin.query("SET LOCAL session_replication_role = replica");
    for (const table of [
      "institution.faculty_exam_term_proposal",
      "institution.faculty_exam_term",
      "audit.institution_admin_event",
      "institution.institution_role",
      "identity.session",
      "identity.user_account",
    ])
      await admin.query(`DELETE FROM ${table} WHERE institution_id = $1`, [institution]);
    await admin.query("DELETE FROM identity.institution WHERE id = $1", [institution]);
    await admin.query("COMMIT");
  } finally {
    await app.end();
    await admin.end();
  }
});

describe("confirming a written window while its period is withdrawn", () => {
  it("waits for the withdrawal, then answers 409 and leaves the proposal pending", async () => {
    expect(await proposals.load(token, "alat-rok-skupljac/1", [period, written])).toEqual({
      status: "ok",
      value: { added: 2, unchanged: 0, superseded: 0 },
    });
    const listed = await proposals.list(token);
    if (listed.status !== "ok") throw new Error(`list: ${listed.status}`);
    const [periodProposal, windowProposal] = listed.value;
    expect(windowProposal?.granularity).toBe("written_window");
    const confirmed = await proposals.confirm(token, periodProposal!.proposalId);
    if (confirmed.status !== "ok") throw new Error(`confirm: ${confirmed.status}`);
    const periodTermId = confirmed.value;

    const withdrawal = await begin();
    const confirm = await begin();
    try {
      await withdrawal.query("SELECT institution.withdraw_faculty_exam_term($1)", [periodTermId]);
      const pid = await pidOf(confirm);
      const answer = confirm
        .query("SELECT institution.confirm_faculty_exam_term_proposal($1)", [
          windowProposal!.proposalId,
        ])
        .then(
          () => "ok",
          (error: { code?: string }) => error.code,
        );
      await waitUntilBlocked(pid);
      await withdrawal.query("COMMIT");
      expect(await answer).toBe("ZD409");
      await confirm.query("ROLLBACK");
    } finally {
      withdrawal.release();
      confirm.release();
    }

    const after = await proposals.list(token);
    expect(after.status === "ok" && after.value.map((p) => p.proposalId)).toEqual([
      windowProposal!.proposalId,
    ]);
    const { rows } = await admin.query<{ standing: number }>(
      "SELECT count(*)::int AS standing FROM institution.faculty_exam_term WHERE institution_id = $1 AND withdrawn_at IS NULL",
      [institution],
    );
    expect(rows).toEqual([{ standing: 0 }]);
  });
});
