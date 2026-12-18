import { createHash, randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createBackchannelLogout } from "../../server/database/index.ts";
import { createOpenSession } from "../../server/database/index.ts";

// openSession against the compose stack (pnpm stack:up, pnpm db:migrate),
// over a real ductus_auth login (B-6, docs/BACKEND.md 4.3). Every
// identifier, token and password below is random and synthetic.
const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
// The logins exist only while this file runs: pgTAP (010) lists every
// membership in a ductus_* role, and logins belong to the environment.
const AUTH_LOGIN = "it_open_session_auth";
const APP_LOGIN = "it_open_session_app";
const password = randomBytes(24).toString("hex");

const suffix = randomBytes(4).toString("hex");
const institution = randomUUID();
const homeOrg = `it-${suffix}.ductus.test`;
const issuer = `https://issuer-${suffix}.test`;

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const pools: pg.Pool[] = [];

function loginPool(login: string) {
  const url = new URL(ADMIN_URL);
  url.username = login;
  url.password = password;
  const pool = new pg.Pool({ connectionString: url.href, max: 1 });
  pools.push(pool);
  return pool;
}

const tokenHash = () => createHash("sha256").update(randomBytes(32)).digest();
const input = (overrides: Partial<Parameters<ReturnType<typeof createOpenSession>>[0]> = {}) => ({
  issuer,
  subject: "sub-it-1",
  uniqueId: `ana@${homeOrg}`,
  homeOrg,
  teacherEligible: false,
  tokenHash: tokenHash(),
  ...overrides,
});

beforeAll(async () => {
  for (const [login, group] of [
    [AUTH_LOGIN, "ductus_auth"],
    [APP_LOGIN, "ductus_app"],
  ]) {
    await admin.query(`DROP ROLE IF EXISTS ${login}`);
    const ddl = await admin.query<{ ddl: string }>(
      "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE %I', $1::text, $2::text, $3::text) AS ddl",
      [login, password, group],
    );
    await admin.query(ddl.rows[0]!.ddl);
  }
  await admin.query(
    "INSERT INTO identity.institution (id, slug, aai_home_org) VALUES ($1, $2, $3)",
    [institution, `it-open-${suffix}`, homeOrg],
  );
  await admin.query(
    "INSERT INTO identity.institution_issuer (institution_id, oidc_issuer) VALUES ($1, $2)",
    [institution, issuer],
  );
});

afterAll(async () => {
  await Promise.all(pools.map((pool) => pool.end()));
  await admin.query("DELETE FROM identity.logout_token_jti WHERE oidc_issuer = $1", [issuer]);
  await admin.query("DELETE FROM identity.person_name WHERE institution_id = $1", [institution]);
  await admin.query("DELETE FROM identity.teacher_eligibility WHERE institution_id = $1", [
    institution,
  ]);
  await admin.query(
    "DELETE FROM identity.session WHERE user_id IN (SELECT id FROM identity.user_account WHERE institution_id = $1)",
    [institution],
  );
  await admin.query("DELETE FROM identity.user_account WHERE institution_id = $1", [institution]);
  await admin.query("DELETE FROM identity.institution_issuer WHERE institution_id = $1", [
    institution,
  ]);
  await admin.query("DELETE FROM identity.institution WHERE id = $1", [institution]);
  await admin.query(`DROP ROLE IF EXISTS ${AUTH_LOGIN}`);
  await admin.query(`DROP ROLE IF EXISTS ${APP_LOGIN}`);
  await admin.end();
});

describe("openSession over a ductus_auth login", () => {
  it("opens a session for a known home organisation and stores only the token hash", async () => {
    const openSession = createOpenSession(loginPool(AUTH_LOGIN));
    const first = input();
    const opened = await openSession(first);
    expect(opened.ok).toBe(true);
    if (!opened.ok) return;
    const hours = (opened.expires.getTime() - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(11.9);
    expect(hours).toBeLessThanOrEqual(12);

    const { rows } = await admin.query(
      `SELECT u.institution_id FROM identity.session s JOIN identity.user_account u ON u.id = s.user_id
        WHERE s.token_hash = $1`,
      [first.tokenHash],
    );
    expect(rows).toEqual([{ institution_id: institution }]);
  });

  it("refuses an unknown or empty home organisation, never mapping it to a default", async () => {
    const openSession = createOpenSession(loginPool(AUTH_LOGIN));
    for (const other of [`nepoznata-${suffix}.test`, "", "demo..ductus test"]) {
      expect(await openSession(input({ subject: `sub-${randomUUID()}`, homeOrg: other }))).toEqual({
        ok: false,
        reason: "refused",
      });
    }
  });

  it("refuses an identity that does not match the account", async () => {
    const openSession = createOpenSession(loginPool(AUTH_LOGIN));
    expect((await openSession(input({ subject: "sub-it-2", uniqueId: `ivo@${homeOrg}` }))).ok).toBe(
      true,
    );
    expect(await openSession(input({ subject: "sub-it-2", uniqueId: `drugi@${homeOrg}` }))).toEqual(
      { ok: false, reason: "refused" },
    );
  });

  it("reports a reused token hash as a conflict", async () => {
    const openSession = createOpenSession(loginPool(AUTH_LOGIN));
    const hash = tokenHash();
    expect((await openSession(input({ tokenHash: hash }))).ok).toBe(true);
    expect(await openSession(input({ tokenHash: hash }))).toEqual({
      ok: false,
      reason: "conflict",
    });
  });

  it("stores both names at login, replaces them at the next and removes them without both (#757)", async () => {
    const openSession = createOpenSession(loginPool(AUTH_LOGIN));
    const who = { subject: "sub-it-3", uniqueId: `mia@${homeOrg}` };
    const nameOf = async () =>
      (
        await admin.query(
          `SELECT n.given_name, n.family_name FROM identity.person_name n
             JOIN identity.user_account u ON u.id = n.user_id AND u.institution_id = n.institution_id
            WHERE u.hr_edu_person_unique_id = $1`,
          [who.uniqueId],
        )
      ).rows;
    expect(
      (await openSession(input({ ...who, givenName: "Mia", familyName: "Primjerić" }))).ok,
    ).toBe(true);
    expect(await nameOf()).toEqual([{ given_name: "Mia", family_name: "Primjerić" }]);
    expect(
      (await openSession(input({ ...who, givenName: "Mia", familyName: "Novak-Test" }))).ok,
    ).toBe(true);
    expect(await nameOf()).toEqual([{ given_name: "Mia", family_name: "Novak-Test" }]);
    expect((await openSession(input(who))).ok).toBe(true);
    expect(await nameOf()).toEqual([]);
  });

  // IDE-F1-SRV-AAI-SCOPE: the home scope is kept with the session and the
  // person through the real fourteen-argument call; an unknown one is NULL
  // and the login stands.
  it("keeps the home scope with the session and the person, and NULL for an unknown one", async () => {
    const openSession = createOpenSession(loginPool(AUTH_LOGIN));
    const who = { subject: "sub-it-scope", uniqueId: `sara@${homeOrg}` };
    const scopes = async (hash: Buffer) =>
      (
        await admin.query<{ session: string | null; account: string | null }>(
          `SELECT s.home_scope AS session, u.home_scope AS account
             FROM identity.session s JOIN identity.user_account u ON u.id = s.user_id
            WHERE s.token_hash = $1`,
          [hash],
        )
      ).rows;
    const first = input({ ...who, homeScope: homeOrg });
    expect((await openSession(first)).ok).toBe(true);
    expect(await scopes(first.tokenHash)).toEqual([{ session: homeOrg, account: homeOrg }]);
    for (const unknown of ["Not A Scope", "", null]) {
      const next = input({ ...who, homeScope: unknown });
      expect((await openSession(next)).ok).toBe(true);
      expect(await scopes(next.tokenHash)).toEqual([{ session: null, account: null }]);
    }
    expect(await scopes(first.tokenHash)).toEqual([{ session: homeOrg, account: null }]);
  });

  // DAN-474 (#1620 E1, E5): only the SHA-256 of the provider's sid is kept,
  // on the session it opened; one the database finds invalid is left out and
  // the login stands.
  it("keeps only the hash of a plain sid and opens the session without an invalid one", async () => {
    const openSession = createOpenSession(loginPool(AUTH_LOGIN));
    const sidHash = async (hash: Buffer) =>
      (
        await admin.query<{ h: Buffer | null }>(
          "SELECT oidc_sid_hash AS h FROM identity.session WHERE token_hash = $1",
          [hash],
        )
      ).rows;
    const plain = input({ sid: `sid-${suffix}` });
    expect((await openSession(plain)).ok).toBe(true);
    expect(await sidHash(plain.tokenHash)).toEqual([
      { h: createHash("sha256").update(`sid-${suffix}`).digest() },
    ]);
    for (const sid of ["", "s".repeat(256), "sid\u0007bell"]) {
      const other = input({ sid });
      expect((await openSession(other)).ok).toBe(true);
      expect(await sidHash(other.tokenHash)).toEqual([{ h: null }]);
    }
  });

  // DAN-304 (#1181, item 14): logins of one account at the same time, some
  // with the right and some without, all open their sessions, none fails on
  // a duplicate key, and one row at most is left.
  it("keeps one teacher right at most when logins of one account run at the same time", async () => {
    const who = { subject: "sub-it-4", uniqueId: `ema@${homeOrg}` };
    expect((await createOpenSession(loginPool(AUTH_LOGIN))(input(who))).ok).toBe(true);
    const logins = Array.from({ length: 6 }, (_, i) =>
      createOpenSession(loginPool(AUTH_LOGIN))(input({ ...who, teacherEligible: i % 2 === 0 })),
    );
    expect((await Promise.all(logins)).map((result) => result.ok)).toEqual(Array(6).fill(true));
    const { rows } = await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM identity.teacher_eligibility e
         JOIN identity.user_account u ON u.id = e.user_id AND u.institution_id = e.institution_id
        WHERE u.hr_edu_person_unique_id = $1`,
      [who.uniqueId],
    );
    expect(rows[0]!.n).toBeLessThanOrEqual(1);
    // The next login decides alone.
    expect(
      (await createOpenSession(loginPool(AUTH_LOGIN))(input({ ...who, teacherEligible: true }))).ok,
    ).toBe(true);
    const after = await admin.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM identity.teacher_eligibility e
         JOIN identity.user_account u ON u.id = e.user_id WHERE u.hr_edu_person_unique_id = $1`,
      [who.uniqueId],
    );
    expect(after.rows[0]!.n).toBe(1);
  });

  it("does not run over a ductus_app login or the admin login", async () => {
    await expect(createOpenSession(loginPool(APP_LOGIN))(input())).rejects.toThrow();
    await expect(createOpenSession(admin)(input())).rejects.toThrow(/not a ductus_auth login/);
  });
});

// DAN-474: the adapter the back-channel route calls, over the same login.
describe("backchannelLogout over a ductus_auth login", () => {
  const jti = () => `jti-${randomBytes(8).toString("hex")}`;

  it("closes the session the sid names, then reports the same jti as replayed", async () => {
    const sid = `sid-bc-${suffix}`;
    const opened = input({ subject: "sub-it-bc-1", uniqueId: `lea@${homeOrg}`, sid });
    expect((await createOpenSession(loginPool(AUTH_LOGIN))(opened)).ok).toBe(true);
    const logout = createBackchannelLogout(loginPool(AUTH_LOGIN));
    const once = jti();
    expect(await logout({ issuer, subject: null, sid, jti: once })).toEqual({
      ok: true,
      closed: 1,
    });
    const { rows } = await admin.query(
      "SELECT closed_at IS NOT NULL AS closed FROM identity.session WHERE token_hash = $1",
      [opened.tokenHash],
    );
    expect(rows).toEqual([{ closed: true }]);
    expect(await logout({ issuer, subject: null, sid, jti: once })).toEqual({
      ok: false,
      reason: "replayed",
    });
    expect(await logout({ issuer, subject: "sub-it-bc-none", sid: null, jti: jti() })).toEqual({
      ok: true,
      closed: 0,
    });
  });

  it("reports input the database refuses as invalid", async () => {
    const logout = createBackchannelLogout(loginPool(AUTH_LOGIN));
    expect(await logout({ issuer, subject: "sub-it-bc-2", sid: null, jti: "" })).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("does not run over a ductus_app login or the admin login", async () => {
    const args = { issuer, subject: "sub-it-bc-3", sid: null, jti: jti() };
    // ductus_app holds no EXECUTE: refused when the query is planned.
    await expect(createBackchannelLogout(loginPool(APP_LOGIN))(args)).rejects.toThrow(
      /permission denied/,
    );
    await expect(createBackchannelLogout(admin)(args)).rejects.toThrow(/not a ductus_auth login/);
  });
});
