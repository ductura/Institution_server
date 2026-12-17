// SRV-SESIJE-UREDAJ-PRIJAVA (follow-up of SRV#1585): the whole login (routes,
// real openid-client, the in-process AAI-shaped provider of test-support) into
// the real identity.open_session, and then app.note_my_session_device over the
// real withActor of the application login, as server/http/auth.ts wires it.
// Afterwards the own sessions list of ANOTHER session of the same person, over
// real HTTP, shows the device of the first session, not "unknown"; the codes
// are the closed families of server/http/profile-sessions/device.ts, and
// neither the User-Agent nor an address is stored. A note that fails does not
// fail the login. The fake provider never leaves this process (D-09). Every
// institution, account, name and User-Agent is random and synthetic.
import { randomBytes, randomUUID } from "node:crypto";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  closePools,
  createOwnSessionsPort,
  createOpenSession,
  createSessionDeviceNote,
  createWithActor,
  type SessionDeviceNote,
} from "../../server/database/index.ts";
import { createOidcClient, loadAuthConfig } from "../../server/external/srce-auth/index.ts";
import {
  createAuthRoutes,
  createDatabases,
  createLayers,
  createProfileSessionsRoutes,
  finishLogin,
  loadAuthDeps,
  LOGIN_COOKIE_NAME,
  startLogin,
  startServer,
  type AuthDeps,
} from "../../server/http/index.ts";
import { hashSessionToken, SESSION_COOKIE_NAME } from "../../server/session/index.ts";

import {
  CLIENT_ID,
  CLIENT_SECRET,
  createTestIdp,
  ISSUER,
  type TestAccount,
} from "../../test-support/test-idp/index.ts";
import { requireLoopbackDatabaseUrl } from "./loopback-database-url.ts";

const ADMIN_URL = requireLoopbackDatabaseUrl(
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura",
  "The login device test runs only against a loopback database (DATABASE_URL).",
);
const suffix = randomBytes(4).toString("hex");
const AUTH_LOGIN = `it_login_device_${suffix}`;
const password = randomBytes(24).toString("hex");
// Metadata may contain the same digits as a browser version. Keep that case
// deterministic: privacy assertions must check the device fields, not UUIDs.
const INSTITUTION = { id: `140${randomUUID().slice(3)}`, homeOrg: `uredaj-${suffix}.ductus.test` };
const APP = "https://ductus.test";
const CALLBACK = `${APP}/api/v1/auth/callback`;
const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const SAFARI_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const EDGE_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0";
const AUTH_ENV = {
  NODE_ENV: "test",
  DUCTUS_AUTH_PROVIDER: "aai-eduhr",
  OIDC_ISSUER: ISSUER,
  OIDC_CLIENT_ID: CLIENT_ID,
  OIDC_CLIENT_SECRET: CLIENT_SECRET,
  OIDC_REDIRECT_URI: CALLBACK,
};
const config = loadAuthConfig(AUTH_ENV);

const admin = new pg.Pool({ connectionString: ADMIN_URL, max: 2 });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL, max: 4 });
const withActor = createWithActor(app);
let authPool: pg.Pool;

beforeAll(async () => {
  const ddl = await admin.query<{ ddl: string }>(
    "SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_auth', $1::text, $2::text) AS ddl",
    [AUTH_LOGIN, password],
  );
  await admin.query(ddl.rows[0]!.ddl);
  await admin.query(
    "INSERT INTO identity.institution (id, slug, aai_home_org) VALUES ($1, $2, $3)",
    [INSTITUTION.id, `it-uredaj-${suffix}`, INSTITUTION.homeOrg],
  );
  await admin.query(
    "INSERT INTO identity.institution_issuer (institution_id, oidc_issuer) VALUES ($1, $2)",
    [INSTITUTION.id, ISSUER],
  );
  const url = new URL(ADMIN_URL);
  url.username = AUTH_LOGIN;
  url.password = password;
  authPool = new pg.Pool({ connectionString: url.href, max: 1 });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterAll(async () => {
  await authPool?.end();
  await app.end();
  // The pool loadAuthDeps reaches through the application withActor.
  await closePools();
  const ids = [INSTITUTION.id];
  const sessions =
    "SELECT s.id FROM identity.session s JOIN identity.user_account u ON u.id = s.user_id WHERE u.institution_id = ANY($1::uuid[])";
  await admin.query(`DELETE FROM identity.session_device WHERE session_id IN (${sessions})`, [ids]);
  for (const table of ["person_name", "teacher_eligibility", "student_affiliation"]) {
    await admin.query(`DELETE FROM identity.${table} WHERE institution_id = ANY($1::uuid[])`, [
      ids,
    ]);
  }
  await admin.query(
    "DELETE FROM identity.session WHERE user_id IN (SELECT id FROM identity.user_account WHERE institution_id = ANY($1::uuid[]))",
    [ids],
  );
  await admin.query("DELETE FROM identity.user_account WHERE institution_id = ANY($1::uuid[])", [
    ids,
  ]);
  await admin.query(
    "DELETE FROM identity.institution_issuer WHERE institution_id = ANY($1::uuid[])",
    [ids],
  );
  await admin.query("DELETE FROM identity.institution WHERE id = ANY($1::uuid[])", [ids]);
  await admin.query(`DROP ROLE IF EXISTS ${AUTH_LOGIN}`);
  await admin.end();
  vi.restoreAllMocks();
});

const account = (sub: string, local: string): TestAccount => ({
  sub,
  uniqueId: `${local}@${INSTITUTION.homeOrg}`,
  homeOrg: INSTITUTION.homeOrg,
  givenName: "Lea",
  familyName: "Izmišljić",
  affiliation: ["student"],
});

/** One whole login of `who` with `userAgent`; the session token it set. */
async function signIn(
  who: TestAccount,
  userAgent: string | undefined,
  /** null: a login without the note, as before this step. */
  noteDevice: SessionDeviceNote | null = createSessionDeviceNote(withActor),
): Promise<string> {
  const idp = createTestIdp(who, ISSUER, "aai");
  const deps: AuthDeps = {
    config,
    oidc: createOidcClient(config, idp.fetch),
    openSession: createOpenSession(authPool),
    closeSession: async () => true,
    closeAllSessions: async () => undefined,
    ...(noteDevice === null ? {} : { noteDevice }),
  };
  const start = await startLogin(new Request(`${APP}/api/v1/auth/login`), deps);
  const attempt = start.headers.getSetCookie().find((c) => c.startsWith(`${LOGIN_COOKIE_NAME}=`))!;
  const headers: Record<string, string> = { cookie: attempt.slice(0, attempt.indexOf(";")) };
  if (userAgent !== undefined) headers["user-agent"] = userAgent;
  const response = await finishLogin(
    new Request(idp.approve(new URL(start.headers.get("location")!), CALLBACK), { headers }),
    deps,
  );
  expect(response.status).toBe(303);
  const cookie = response.headers
    .getSetCookie()
    .find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`) && !c.includes("Max-Age=0"));
  expect(cookie).toBeDefined();
  return cookie!.slice(cookie!.indexOf("=") + 1, cookie!.indexOf(";"));
}

/**
 * One whole login of `who` over real HTTP through the production adapter:
 * createAuthRoutes (its webRequest) over loadAuthDeps (its noteDevice over
 * the application withActor). Only the provider's fetch and openSession over
 * this file's ductus_auth login are replaced; the device note is the one the
 * server uses. The session token the callback set.
 */
async function signInOverHttp(who: TestAccount, userAgent: string): Promise<string> {
  const idp = createTestIdp(who, ISSUER, "aai");
  const load = (): AuthDeps => ({
    ...loadAuthDeps(AUTH_ENV),
    oidc: createOidcClient(config, idp.fetch),
    openSession: createOpenSession(authPool),
  });
  const server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: APP }),
    routes: createAuthRoutes(AUTH_ENV, load),
  });
  try {
    const base = `http://127.0.0.1:${server.port}`;
    const start = await fetch(`${base}/api/v1/auth/login`, {
      redirect: "manual",
      headers: { "user-agent": userAgent },
    });
    expect(start.status).toBe(303);
    const attempt = start.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${LOGIN_COOKIE_NAME}=`))!;
    expect(attempt).toBeDefined();
    const back = new URL(String(idp.approve(new URL(start.headers.get("location")!), CALLBACK)));
    expect(`${back.origin}${back.pathname}`).toBe(CALLBACK);
    const response = await fetch(`${base}${back.pathname}${back.search}`, {
      redirect: "manual",
      headers: { cookie: attempt.slice(0, attempt.indexOf(";")), "user-agent": userAgent },
    });
    expect(response.status).toBe(303);
    const cookie = response.headers
      .getSetCookie()
      .find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`) && !c.includes("Max-Age=0"));
    expect(cookie).toBeDefined();
    return cookie!.slice(cookie!.indexOf("=") + 1, cookie!.indexOf(";"));
  } finally {
    await server.close();
  }
}

/** The session row id of a token, as the list names it. */
async function sessionIdOf(token: string): Promise<string> {
  const { rows } = await admin.query<{ id: string }>(
    "SELECT id FROM identity.session WHERE token_hash = $1",
    [hashSessionToken(token)],
  );
  expect(rows).toHaveLength(1);
  return rows[0]!.id;
}

type Listed = { sessionId: string; browser: string; platform: string; current: boolean };

/** GET /api/v1/profile/sessions over real HTTP as `token`, with `userAgent`. */
async function listAs(token: string, userAgent: string): Promise<Listed[]> {
  const server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: APP }),
    routes: createProfileSessionsRoutes(createOwnSessionsPort(withActor)),
  });
  try {
    const response = await fetch(`http://127.0.0.1:${server.port}/api/v1/profile/sessions`, {
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
        origin: APP,
        "sec-fetch-site": "same-origin",
        "user-agent": userAgent,
      },
    });
    expect(response.status).toBe(200);
    return ((await response.json()) as { sessions: Listed[] }).sessions;
  } finally {
    await server.close();
  }
}

describe("the device of every session is noted at login", () => {
  it("another session's list shows the device of a session that never opened the list", async () => {
    const lea = account(`sub-lea-${suffix}`, "lea");
    const phone = await signIn(lea, SAFARI_IPHONE);
    const laptop = await signIn(lea, FIREFOX_LINUX);
    const [phoneId, laptopId] = [await sessionIdOf(phone), await sessionIdOf(laptop)];

    // The laptop lists from another browser: its own device stays the one of
    // its login (the first note stays), and the phone, which never listed,
    // has its own device rather than "unknown".
    const listed = await listAs(laptop, EDGE_WINDOWS);
    expect(
      listed.map((each) => [each.sessionId, each.browser, each.platform, each.current]),
    ).toEqual([
      [laptopId, "firefox", "linux", true],
      [phoneId, "safari", "ios", false],
    ]);

    // Only the closed codes are stored: no User-Agent, version or address.
    const { rows } = await admin.query<{ row: string }>(
      "SELECT to_jsonb(d)::text AS row FROM identity.session_device d WHERE session_id = ANY($1::uuid[])",
      [[phoneId, laptopId]],
    );
    expect(rows).toHaveLength(2);
    for (const { row } of rows) {
      const stored = JSON.parse(row) as Record<string, unknown>;
      expect([phoneId, laptopId]).toContain(stored.session_id);
      expect(Object.keys(stored).sort()).toEqual([
        "browser",
        "institution_id",
        "noted_at",
        "platform",
        "session_id",
      ]);
      expect(stored.institution_id).toBe(INSTITUTION.id);
      expect(stored.noted_at).toEqual(expect.any(String));
      expect([stored.browser, stored.platform]).toEqual(
        stored.session_id === phoneId ? ["safari", "ios"] : ["firefox", "linux"],
      );
    }
  });

  it("before this step the same login left the session unknown (the note is what fills it)", async () => {
    const ivo = account(`sub-ivo-${suffix}`, "ivo");
    const silent = await signIn(ivo, FIREFOX_LINUX, null);
    const other = await signIn(ivo, SAFARI_IPHONE);
    const listed = await listAs(other, SAFARI_IPHONE);
    const silentRow = listed.find((each) => each.sessionId !== listed[0]!.sessionId)!;
    expect(silentRow.sessionId).toBe(await sessionIdOf(silent));
    expect([silentRow.browser, silentRow.platform]).toEqual(["unknown", "unknown"]);
  });

  it("a login without a User-Agent notes nothing, and one whose note fails still signs in", async () => {
    const mia = account(`sub-mia-${suffix}`, "mia");
    const bare = await signIn(mia, undefined);
    const failing: SessionDeviceNote = async () => {
      throw Object.assign(new Error("database gone"), { code: "08006" });
    };
    const failed = await signIn(mia, EDGE_WINDOWS, failing);
    const viewer = await signIn(mia, FIREFOX_LINUX);
    const byId = new Map(
      (await listAs(viewer, FIREFOX_LINUX)).map((each) => [each.sessionId, each]),
    );
    expect(byId.size).toBe(3);
    for (const token of [bare, failed]) {
      const row = byId.get(await sessionIdOf(token))!;
      expect([row.browser, row.platform]).toEqual(["unknown", "unknown"]);
    }
    expect(byId.get(await sessionIdOf(viewer))).toMatchObject({
      browser: "firefox",
      platform: "linux",
      current: true,
    });
  });

  it("a login over the production HTTP adapter notes the device (webRequest and loadAuthDeps)", async () => {
    // Fails if webRequest stops passing the User-Agent or loadAuthDeps stops
    // giving noteDevice: the phone would then be "unknown", the bug itself.
    const ana = account(`sub-ana-${suffix}`, "ana");
    const phone = await signInOverHttp(ana, SAFARI_IPHONE);
    const laptop = await signInOverHttp(ana, FIREFOX_LINUX);
    const [phoneId, laptopId] = [await sessionIdOf(phone), await sessionIdOf(laptop)];
    const listed = await listAs(laptop, EDGE_WINDOWS);
    expect(
      listed.map((each) => [each.sessionId, each.browser, each.platform, each.current]),
    ).toEqual([
      [laptopId, "firefox", "linux", true],
      [phoneId, "safari", "ios", false],
    ]);
    const { rows } = await admin.query<{ row: string }>(
      "SELECT to_jsonb(d)::text AS row FROM identity.session_device d WHERE session_id = ANY($1::uuid[])",
      [[phoneId, laptopId]],
    );
    expect(rows).toHaveLength(2);
    for (const { row } of rows) {
      const stored = JSON.parse(row) as Record<string, unknown>;
      expect([phoneId, laptopId]).toContain(stored.session_id);
      expect(Object.keys(stored).sort()).toEqual([
        "browser",
        "institution_id",
        "noted_at",
        "platform",
        "session_id",
      ]);
      expect(stored.institution_id).toBe(INSTITUTION.id);
      expect(stored.noted_at).toEqual(expect.any(String));
      expect([stored.browser, stored.platform]).toEqual(
        stored.session_id === phoneId ? ["safari", "ios"] : ["firefox", "linux"],
      );
    }
  });
});
