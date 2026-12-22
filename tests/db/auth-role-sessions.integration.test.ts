// Real OIDC HTTP redirects, production auth dependencies and PostgreSQL for
// every account kind. No session opener, role reader or logout port is faked.
// The provider, people, institution and database login are local test fixtures.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createFakeOidc, simulatedAccountId } from "../../packages/test-fakes/oidc/index.ts";
import {
  createAppAdminRouteFor,
  createAuthRoutes,
  createDatabases,
  createLayers,
  createMeRouteFor,
  type Running,
  startServer,
} from "../../server/http/index.ts";
import { ACCOUNT_KINDS, type AccountKind } from "../../server/roles/index.ts";
import {
  DEVICE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  sessionTokenFromCookie,
} from "../../server/session/index.ts";
import { createRateLimiter, DEFAULT_RATE_LIMITS } from "../../server/traffic/index.ts";

const ADMIN_URL =
  process.env.DATABASE_URL ?? "postgres://ductus:ductus-local-only@127.0.0.1:54329/ductura";
const suffix = randomBytes(5).toString("hex");
const institution = randomUUID();
const domain = `roles-${suffix}.example.invalid`;
const authLogin = `it_role_auth_${suffix}`;
const admin = new pg.Pool({ connectionString: ADMIN_URL });
const databases = createDatabases();
const env: Record<string, string | undefined> = { NODE_ENV: "test" };
const ids = new Map<AccountKind, string>();
const deviceHashes = new Set<string>();
let server: Running | undefined;
let provider: Server | undefined;
let origin = "";
let issuer = "";

function redirect(response: Response, base: string): string {
  expect([302, 303]).toContain(response.status);
  const target = response.headers.get("location");
  if (target === null) throw new Error("expected an authentication redirect");
  return new URL(target, base).href;
}

/** HTTP-only browser: preserve Set-Cookie and follow each redirect explicitly. */
function browser() {
  const cookies = new Map<string, string>();
  const request = async (url: string, init: RequestInit = {}) => {
    const response = await fetch(url, {
      ...init,
      redirect: "manual",
      headers: {
        cookie: [...cookies].map(([key, value]) => `${key}=${value}`).join("; "),
        ...init.headers,
      },
    });
    for (const header of response.headers.getSetCookie()) {
      const pair = header.split(";")[0]!;
      const at = pair.indexOf("=");
      const key = pair.slice(0, at);
      if (/Max-Age=0|expires=Thu, 01 Jan 1970/iu.test(header)) cookies.delete(key);
      else cookies.set(key, pair.slice(at + 1));
    }
    return response;
  };
  return { request, cookies };
}

async function signIn(kind: AccountKind) {
  const client = browser();
  const start = await client.request(`${origin}/api/v1/auth/login?returnTo=/aplikacija/`);
  const authorize = redirect(start, origin);
  expect(new URL(authorize).origin).toBe(issuer);
  const interaction = redirect(await client.request(authorize), authorize);
  const account = simulatedAccountId({
    role: kind === "student" ? "student" : "nastavnik",
    user: kind.replaceAll("_", "-"),
    domain,
  });
  const resume = redirect(
    await client.request(`${interaction}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ account }).toString(),
    }),
    interaction,
  );
  const callback = redirect(await client.request(resume), resume);
  expect(new URL(callback).pathname).toBe("/api/v1/auth/callback");
  expect(new URL(callback).origin).toBe(origin);
  const answer = await client.request(callback);
  expect(answer.status).toBe(303);
  expect(answer.headers.get("location")).toBe(`${origin}/aplikacija/`);
  const device = client.cookies.get(DEVICE_COOKIE_NAME);
  if (device !== undefined) deviceHashes.add(createHash("sha256").update(device).digest("hex"));
  const token = client.cookies.get(SESSION_COOKIE_NAME);
  if (token === undefined) throw new Error("successful login did not issue a session cookie");
  return { ...client, token };
}

function api(path: string, token: string, method = "GET") {
  return fetch(`${origin}/api/v1/${path}`, {
    method,
    redirect: "manual",
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${token}`,
      origin,
      "sec-fetch-site": "same-origin",
    },
  });
}

beforeAll(async () => {
  // This throwaway login has the same narrow role as the actual callback.
  const password = randomBytes(24).toString("hex");
  const { rows } = await admin.query<{ ddl: string }>(
    `SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB
      NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_auth', $1::text, $2::text) AS ddl`,
    [authLogin, password],
  );
  await admin.query(rows[0]!.ddl);
  const authUrl = new URL(ADMIN_URL);
  authUrl.username = authLogin;
  authUrl.password = password;
  vi.stubEnv("AUTH_DATABASE_URL", authUrl.href);

  const baseLayers = createLayers({
    expectedOrigin: null,
    // The local batch performs 18 complete logins from one address. Keep the
    // real limiter, with a budget for both the login and callback of each.
    rateLimiter: createRateLimiter({
      limits: { ...DEFAULT_RATE_LIMITS, login: { perIp: 60, perAccount: null } },
      sessionTokenOf: (request) => sessionTokenFromCookie(request.headers.cookie),
    }),
  });
  let originCheck = baseLayers.originCheck;
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases,
    layers: { ...baseLayers, originCheck: (req, res) => originCheck(req, res) },
    routes: [
      ...createAuthRoutes(env),
      createMeRouteFor(databases.main),
      createAppAdminRouteFor(databases.main),
    ],
  });
  origin = `http://127.0.0.1:${server.port}`;
  originCheck = createLayers({ expectedOrigin: origin }).originCheck;
  provider = createServer();
  await new Promise<void>((done) => provider!.listen(0, "127.0.0.1", done));
  issuer = `http://127.0.0.1:${(provider.address() as AddressInfo).port}`;
  const callback = `${origin}/api/v1/auth/callback`;
  const fake = createFakeOidc({
    issuer,
    redirectUris: [callback],
    postLogoutRedirectUris: [`${origin}/`],
    backchannelLogoutUri: `${origin}/api/v1/auth/backchannel-logout`,
    mode: "success",
  });
  provider.on("request", (req, res) => fake.emit("request", req, res));
  Object.assign(env, {
    DUCTUS_AUTH_PROVIDER: "fake-oidc",
    OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: "ductus-local",
    OIDC_CLIENT_SECRET: "ductus-local-only",
    OIDC_REDIRECT_URI: callback,
  });
  await admin.query("INSERT INTO identity.institution (id, slug, aai_home_org) VALUES ($1,$2,$3)", [
    institution,
    `roles-${suffix}`,
    domain,
  ]);
  await admin.query(
    "INSERT INTO identity.institution_issuer (institution_id, oidc_issuer) VALUES ($1,$2)",
    [institution, issuer],
  );

  // Affiliation is not authority: the first staff login grants none of the
  // local roles. Only the normal out-of-band provisioning below grants them.
  for (const kind of ACCOUNT_KINDS) {
    const { token } = await signIn(kind);
    expect((await api("app-admin", token)).status).toBe(403);
    const found = await admin.query<{ id: string }>(
      `SELECT id FROM identity.user_account
       WHERE institution_id=$1 AND hr_edu_person_unique_id=$2`,
      [institution, `${kind.replaceAll("_", "-")}@${domain}`],
    );
    ids.set(kind, found.rows[0]!.id);
    expect((await api("auth/logout", token, "POST")).status).toBe(303);
  }
  await admin.query("SELECT institution.appoint_institution_admin($1, $2)", [
    ids.get("institution_admin"),
    "Synthetic role integration request",
  ]);
  await admin.query(
    `INSERT INTO institution.institution_role
       (institution_id,user_id,role,confirmed_by,confirmed_at) VALUES ($1,$2,'teacher',$3,now())`,
    [institution, ids.get("teacher"), ids.get("institution_admin")],
  );
  await admin.query(
    `INSERT INTO identity.network_engineer_appointment (institution_id,user_id,appointed_by)
     VALUES ($1,$2,$3)`,
    [institution, ids.get("network_engineer"), ids.get("institution_admin")],
  );
  await admin.query("INSERT INTO identity.app_admin (user_id,institution_id) VALUES ($1,$2)", [
    ids.get("app_admin"),
    institution,
  ]);
  // ARH-B1b: no default student; the student role comes from a real
  // relationship, an open student membership of a course.
  await admin.query(
    `WITH c AS (
       INSERT INTO institution.course (institution_id,name,academic_year,ai_policy,created_by)
       VALUES ($1,'Kolegij (test)','2026/2027','prohibited',$2) RETURNING id)
     INSERT INTO institution.course_member (course_id,institution_id,user_id,role)
     SELECT id,$1,$3,'student' FROM c`,
    [institution, ids.get("teacher"), ids.get("student")],
  );
}, 60_000);

afterAll(async () => {
  await server?.close();
  if (provider) await new Promise<void>((done) => provider!.close(() => done()));
  await databases.close();
  vi.unstubAllEnvs();
  const cleaner = await admin.connect();
  try {
    await cleaner.query("BEGIN");
    // The local fixture's append-only appointment audit is removed together
    // with its people; this transaction can never target a remote database.
    await cleaner.query("SET LOCAL session_replication_role = replica");
    await cleaner.query("DELETE FROM audit.teacher_role_event WHERE institution_id=$1", [
      institution,
    ]);
    for (const table of [
      "institution.course_member",
      "institution.course",
      "institution.institution_role",
      "identity.app_admin",
      "identity.network_engineer_appointment",
      "identity.student_study_status",
      "identity.student_affiliation",
      "identity.staff_affiliation",
      "identity.teacher_eligibility",
      "identity.person_name",
      "identity.user_preference",
      "identity.session_device",
      "identity.session",
      "identity.user_account",
      "identity.institution_issuer",
    ])
      await cleaner.query(`DELETE FROM ${table} WHERE institution_id=$1`, [institution]);
    await cleaner.query("DELETE FROM identity.institution WHERE id=$1", [institution]);
    await cleaner.query("DELETE FROM identity.device WHERE hash=ANY($1::bytea[])", [
      [...deviceHashes].map((hash) => Buffer.from(hash, "hex")),
    ]);
    await cleaner.query("COMMIT");
    await cleaner.query(`DROP ROLE IF EXISTS ${authLogin}`);
  } finally {
    cleaner.release();
    await admin.end();
  }
});

describe("all account kinds through OIDC, real HTTP and PostgreSQL", () => {
  it.each(ACCOUNT_KINDS)(
    "%s: logout ends only the calling session and rejects its old cookie",
    async (kind) => {
      const current = await signIn(kind);
      const other = await signIn(kind);
      const me = await api("me", current.token);
      expect(me.status).toBe(200);
      expect(await me.json()).toMatchObject({
        institution: { slug: `roles-${suffix}` },
        // ARH-B1b: app_admin is a flag, not a role, and no role is defaulted.
        roles: kind === "app_admin" ? [] : [kind],
        appAdmin: kind === "app_admin",
        sessionTag: expect.stringMatching(/^[0-9a-f]{64}$/u),
      });
      expect((await api("app-admin", current.token)).status).toBe(kind === "app_admin" ? 200 : 403);
      const out = await api("auth/logout", current.token, "POST");
      expect(out.status).toBe(303);
      expect(new URL(out.headers.get("location")!).origin).toBe(issuer);
      expect(out.headers.getSetCookie()).toContain(
        `${SESSION_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
      );
      expect((await api("me", current.token)).status).toBe(401);
      expect((await api("app-admin", current.token)).status).toBe(401);
      expect((await api("me", other.token)).status).toBe(200);
      expect((await api("auth/logout", other.token, "POST")).status).toBe(303);
    },
  );

  it.each(["absolute", "idle"] as const)(
    "%s expiry rejects an authenticated app administrator",
    async (expiry) => {
      const { token } = await signIn("app_admin");
      expect((await api("app-admin", token)).status).toBe(200);
      await admin.query(
        `UPDATE identity.session SET created_at=now()-interval '4 hours',
       last_seen_at=now()-CASE WHEN $2 THEN interval '0 minutes' ELSE interval '3 hours' END,
       expires_at=now()+CASE WHEN $2 THEN interval '-1 minute' ELSE interval '1 hour' END
       WHERE token_hash=sha256(convert_to($1,'UTF8'))`,
        [token, expiry === "absolute"],
      );
      expect((await api("me", token)).status).toBe(401);
      expect((await api("app-admin", token)).status).toBe(401);
    },
  );

  it("revocation removes application-admin rights on the next request without inventing a logout", async () => {
    const { token } = await signIn("app_admin");
    expect((await api("app-admin", token)).status).toBe(200);
    await admin.query("UPDATE identity.app_admin SET revoked_at=now() WHERE user_id=$1", [
      ids.get("app_admin"),
    ]);
    expect((await api("app-admin", token)).status).toBe(403);
    expect((await api("me", token)).status).toBe(200);
    expect((await api("auth/logout", token, "POST")).status).toBe(303);
    expect((await api("me", token)).status).toBe(401);
  });
});
