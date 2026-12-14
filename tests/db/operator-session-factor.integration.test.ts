// Database boundary and real row-lock races. Calls below represent the
// trusted signature verifier; cryptographic verification is tested by the
// composed HTTP/WebAuthn journey, not by these synthetic key bytes.
import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createWithActor } from "../../server/database/index.ts";
import { newSessionToken } from "../../server/session/index.ts";

const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const APP_URL =
  process.env.APP_DATABASE_URL ??
  "postgres://ductus_app_local:ductus-app-local-only@127.0.0.1:54329/ductura";
const suffix = randomBytes(5).toString("hex");
const authLogin = `it_factor_auth_${suffix}`;
const institution = randomUUID();
const user = randomUUID();
const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 3 });
const app = new pg.Pool({ connectionString: APP_URL });
const withActor = createWithActor(app);
let auth: pg.Pool;
let sessions: ReturnType<typeof newSessionToken>[];
let credential: Buffer;

const CONFIRM = "SELECT identity.confirm_webauthn_session($1::bytea,$2::bytea,$3::bigint)";
const confirm = (which: number, counter: number) =>
  auth.query(CONFIRM, [sessions[which]!.tokenHash, credential, counter]);
const state = (which: number) =>
  withActor(
    sessions[which]!.token,
    async (tx) =>
      (await tx.query<{ state: string }>("SELECT app.operator_session_state() AS state")).rows[0]!
        .state,
  );
const outcome = (promise: Promise<unknown>) =>
  promise.then(
    () => "ok",
    (error: unknown) => (error as { code: string }).code,
  );

/** Observe actual lock waits before changing a row; no scheduling guess. */
async function waiting(count: number) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const { rows } = await admin.query<{ n: number }>(
      `SELECT count(*)::integer AS n FROM pg_stat_activity
        WHERE application_name=$1 AND wait_event_type='Lock'`,
      [authLogin],
    );
    if (rows[0]?.n === count) return;
    await new Promise((done) => setTimeout(done, 10));
  }
  throw new Error("confirmation did not reach the expected row locks");
}

beforeAll(async () => {
  const password = randomBytes(24).toString("hex");
  const ddl = await admin.query<{ ddl: string }>(
    `SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB
      NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_auth',$1::text,$2::text) AS ddl`,
    [authLogin, password],
  );
  await admin.query(ddl.rows[0]!.ddl);
  const url = new URL(ADMIN_URL);
  url.username = authLogin;
  url.password = password;
  auth = new pg.Pool({ connectionString: url.href, max: 2, application_name: authLogin });
  await admin.query("INSERT INTO identity.institution (id,slug) VALUES ($1,$2)", [
    institution,
    `factor-${suffix}`,
  ]);
  await admin.query(
    `INSERT INTO identity.user_account
       (id,institution_id,oidc_issuer,oidc_subject,hr_edu_person_unique_id)
     VALUES ($1,$2,'https://issuer.example.invalid',$3,$4)`,
    [user, institution, `factor-${suffix}`, `factor-${suffix}@example.invalid`],
  );
  await admin.query(
    "INSERT INTO identity.platform_operator (user_id,institution_id) VALUES ($1,$2)",
    [user, institution],
  );
});

beforeEach(async () => {
  sessions = [newSessionToken(), newSessionToken()];
  credential = randomBytes(32);
  for (const session of sessions)
    await admin.query(
      `INSERT INTO identity.session (token_hash,user_id,institution_id,expires_at)
       VALUES ($1,$2,$3,now()+interval '1 hour')`,
      [session.tokenHash, user, institution],
    );
  await admin.query(
    `INSERT INTO identity.webauthn_credential (user_id,institution_id,credential_id,public_key)
     VALUES ($1,$2,$3,$4)`,
    [user, institution, credential, Buffer.from([1])],
  );
});

afterEach(async () => {
  await admin.query("DELETE FROM identity.session WHERE user_id=$1", [user]);
  await admin.query("DELETE FROM identity.webauthn_credential WHERE user_id=$1", [user]);
});

afterAll(async () => {
  await auth?.end();
  await app.end();
  await admin.query("DELETE FROM identity.platform_operator WHERE user_id=$1", [user]);
  await admin.query("DELETE FROM identity.user_account WHERE id=$1", [user]);
  await admin.query("DELETE FROM identity.institution WHERE id=$1", [institution]);
  await admin.query(`DROP ROLE IF EXISTS ${authLogin}`);
  await admin.end();
});

describe("operator session factor database boundary", () => {
  it("only the auth login confirms, and a parallel session inherits no proof", async () => {
    expect(await state(0)).toBe("unconfirmed");
    await expect(
      withActor(sessions[0]!.token, (tx) =>
        tx.query(CONFIRM, [sessions[0]!.tokenHash, credential, 1]),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await confirm(0, 1);
    expect(await state(0)).toBe("confirmed");
    expect(await state(1)).toBe("unconfirmed");
    await expect(confirm(1, 1)).rejects.toMatchObject({ code: "ZD409" });
    expect(await state(1)).toBe("unconfirmed");
  });

  it("two confirmations racing for one counter create exactly one proof", async () => {
    const lock = await admin.connect();
    try {
      await lock.query("BEGIN");
      await lock.query(
        "SELECT id FROM identity.webauthn_credential WHERE credential_id=$1 FOR UPDATE",
        [credential],
      );
      const attempts = [outcome(confirm(0, 1)), outcome(confirm(1, 1))];
      await waiting(2);
      await lock.query("COMMIT");
      expect((await Promise.all(attempts)).sort()).toEqual(["ZD409", "ok"]);
      expect((await Promise.all([state(0), state(1)])).sort()).toEqual([
        "confirmed",
        "unconfirmed",
      ]);
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }
  });

  it("logout while waiting for the session row prevents both counter use and proof", async () => {
    const lock = await admin.connect();
    try {
      await lock.query("BEGIN");
      await lock.query("SELECT id FROM identity.session WHERE token_hash=$1 FOR UPDATE", [
        sessions[0]!.tokenHash,
      ]);
      const attempt = outcome(confirm(0, 1));
      await waiting(1);
      await lock.query(
        "UPDATE identity.session SET closed_at=now(),close_reason='logout' WHERE token_hash=$1",
        [sessions[0]!.tokenHash],
      );
      await lock.query("COMMIT");
      expect(await attempt).toBe("ZD401");
      expect(
        (
          await admin.query(
            "SELECT sign_count::integer AS n FROM identity.webauthn_credential WHERE credential_id=$1",
            [credential],
          )
        ).rows[0]?.n,
      ).toBe(0);
      await expect(state(0)).rejects.toMatchObject({ code: "ZD401" });
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }
  });

  it("credential revocation while waiting is rechecked before a proof is written", async () => {
    const lock = await admin.connect();
    try {
      await lock.query("BEGIN");
      await lock.query(
        "SELECT id FROM identity.webauthn_credential WHERE credential_id=$1 FOR UPDATE",
        [credential],
      );
      const attempt = outcome(confirm(0, 1));
      await waiting(1);
      await lock.query(
        "UPDATE identity.webauthn_credential SET revoked_at=clock_timestamp() WHERE credential_id=$1",
        [credential],
      );
      await lock.query("COMMIT");
      expect(await attempt).toBe("ZD403");
      expect(await state(0)).toBe("unconfirmed");
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }
  });

  it("session deletion removes an existing proof and refuses a confirmation already waiting", async () => {
    await confirm(0, 1);
    const lock = await admin.connect();
    try {
      await lock.query("BEGIN");
      await lock.query("SELECT id FROM identity.session WHERE token_hash=$1 FOR UPDATE", [
        sessions[0]!.tokenHash,
      ]);
      const attempt = outcome(confirm(0, 2));
      await waiting(1);
      await lock.query("DELETE FROM identity.session WHERE token_hash=$1", [
        sessions[0]!.tokenHash,
      ]);
      await lock.query("COMMIT");
      expect(await attempt).toBe("ZD401");
      expect(
        (
          await admin.query(
            "SELECT count(*)::integer AS n FROM identity.session_webauthn_confirmation WHERE institution_id=$1",
            [institution],
          )
        ).rows[0]?.n,
      ).toBe(0);
      expect(
        (
          await admin.query(
            "SELECT sign_count::integer AS n FROM identity.webauthn_credential WHERE credential_id=$1",
            [credential],
          )
        ).rows[0]?.n,
      ).toBe(1);
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }
  });

  it("absolute expiry during a credential lock wait uses the clock after the wait", async () => {
    await admin.query(
      "UPDATE identity.session SET expires_at=clock_timestamp()+interval '2 seconds' WHERE token_hash=$1",
      [sessions[0]!.tokenHash],
    );
    const lock = await admin.connect();
    try {
      await lock.query("BEGIN");
      await lock.query(
        "SELECT id FROM identity.webauthn_credential WHERE credential_id=$1 FOR UPDATE",
        [credential],
      );
      const attempt = outcome(confirm(0, 1));
      await waiting(1);
      for (let attempt = 0; attempt < 300; attempt += 1) {
        const { rows } = await admin.query<{ expired: boolean }>(
          "SELECT expires_at<=clock_timestamp() AS expired FROM identity.session WHERE token_hash=$1",
          [sessions[0]!.tokenHash],
        );
        if (rows[0]?.expired) break;
        await new Promise((done) => setTimeout(done, 10));
      }
      await lock.query("COMMIT");
      expect(await attempt).toBe("ZD401");
      expect(
        (
          await admin.query(
            `SELECT count(*)::integer AS n FROM identity.session_webauthn_confirmation f
             JOIN identity.session s ON s.id=f.session_id WHERE s.user_id=$1`,
            [user],
          )
        ).rows[0]?.n,
      ).toBe(0);
    } finally {
      await lock.query("ROLLBACK");
      lock.release();
    }
  });
});
