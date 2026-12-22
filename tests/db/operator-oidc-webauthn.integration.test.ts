// Genuine local OIDC redirects and signed WebAuthn assertions over HTTP,
// production auth/app database roles and a real privileged PostgreSQL write.
// Identities, keys and networks are synthetic. No authority port is a stub.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer, request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createSoftwareAuthenticator,
  type SoftwareAuthenticator,
} from "../../packages/test-fakes/fido2/index.ts";
import { createFakeOidc, simulatedAccountId } from "../../packages/test-fakes/oidc/index.ts";
import type { WithActor } from "../../server/database/index.ts";
import {
  apsSignInRefusalRedirect,
  createAuthRoutes,
  createDatabases,
  createInfrastructurePermissionRoutesFor,
  createInternalOperatorSignInRoute,
  createLayers,
  createMeRouteFor,
  createOperatorPolicyFor,
  createOpsApsSignInRoute,
  createWebAuthnRoutesFor,
  type Route,
  type Running,
  startServer,
} from "../../server/http/index.ts";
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
const domain = `ops-${suffix}.example.invalid`;
const authLogin = `it_ops_auth_${suffix}`;
const admin = new pg.Pool({ connectionString: ADMIN_URL });
const databases = createDatabases();
const env: Record<string, string | undefined> = {
  NODE_ENV: "test",
  OPERATOR_ALLOWED_NETWORKS: "127.0.0.1/32",
};
// ARH-S7c: the sign-in to Aplication_server, its address and token invented.
const APS_RETURN = "http://localhost:3120/administracija/api/v1/prijava/srv/povratak";
const APS_TOKEN = randomBytes(32).toString("hex");
const apsEnv = {
  DUCTURA_APS_OPERATOR_LOGIN_URL: APS_RETURN,
  DUCTURA_OPERATOR_EXCHANGE_TOKEN: APS_TOKEN,
};
const deviceHashes = new Set<string>();
let server: Running;
let provider: Server;
let origin: string;
let issuer: string;
let operator: string;
let recipient: string;
let key: SoftwareAuthenticator;
let afterPolicyRead: (() => Promise<unknown>) | undefined;

// The transition hook observes a committed real transaction. It supplies no
// auth answer; both reads still execute the production RPC in PostgreSQL.
const policyWithActor: WithActor = async (token, run) => {
  const result = await databases.main.withActor(token, run);
  const transition = afterPolicyRead;
  afterPolicyRead = undefined;
  await transition?.();
  return result;
};

function redirected(response: Response, base: string) {
  expect([302, 303]).toContain(response.status);
  return new URL(response.headers.get("location")!, base).href;
}

async function signIn(name: string) {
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
      cookies.set(pair.slice(0, at), pair.slice(at + 1));
    }
    return response;
  };
  const authorize = redirected(
    await request(`${origin}/api/v1/auth/login?returnTo=/aplikacija/`),
    origin,
  );
  expect(new URL(authorize).origin).toBe(issuer);
  const interaction = redirected(await request(authorize), authorize);
  const resume = redirected(
    await request(`${interaction}/login`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        account: simulatedAccountId({ role: "nastavnik", user: name, domain }),
      }).toString(),
    }),
    interaction,
  );
  const callback = redirected(await request(resume), resume);
  expect(new URL(callback).origin).toBe(origin);
  expect(new URL(callback).pathname).toBe("/api/v1/auth/callback");
  const answer = await request(callback);
  expect(answer.status).toBe(303);
  expect(answer.headers.get("location")).toBe(`${origin}/aplikacija/`);
  const device = cookies.get(DEVICE_COOKIE_NAME);
  if (device) deviceHashes.add(createHash("sha256").update(device).digest("hex"));
  const token = cookies.get(SESSION_COOKIE_NAME);
  if (!token) throw new Error("login did not issue a session");
  return token;
}

function api(path: string, token: string, body?: unknown, target = origin, headers = {}) {
  return fetch(`${target}/api/v1/${path}`, {
    method: body === undefined ? "GET" : "POST",
    redirect: "manual",
    headers: {
      cookie: `${SESSION_COOKIE_NAME}=${token}`,
      origin,
      "sec-fetch-site": "same-origin",
      "content-type": "application/json",
      ...headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
const ops = (token: string) => api("ops/infrastructure-permissions", token);
async function challenge(token: string, purpose: "registration" | "assertion") {
  const answer = await api("auth/webauthn/challenge", token, { purpose });
  expect(answer.status).toBe(200);
  return Buffer.from(((await answer.json()) as { challenge: string }).challenge, "base64url");
}
const wire = (bytes: Buffer) => bytes.toString("base64url");
async function register(token: string, authenticator: SoftwareAuthenticator) {
  const made = authenticator.register(await challenge(token, "registration"));
  expect(
    (
      await api("auth/webauthn/registration", token, {
        clientDataJSON: wire(made.clientDataJSON),
        authenticatorData: wire(made.authenticatorData),
        credentialId: wire(made.credentialId),
      })
    ).status,
  ).toBe(204);
}
async function assertion(token: string, authenticator = key) {
  const made = authenticator.assert(await challenge(token, "assertion"));
  return {
    clientDataJSON: wire(made.clientDataJSON),
    authenticatorData: wire(made.authenticatorData),
    credentialId: wire(made.credentialId),
    signature: wire(made.signature),
  };
}
async function confirmed() {
  const token = await signIn("operator");
  expect((await ops(token)).status).toBe(403);
  expect((await api("auth/webauthn/assertion", token, await assertion(token))).status).toBe(204);
  expect((await ops(token)).status).toBe(200);
  return token;
}

beforeAll(async () => {
  const password = randomBytes(24).toString("hex");
  const { rows } = await admin.query<{ ddl: string }>(
    `SELECT format('CREATE ROLE %I LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB
      NOCREATEROLE NOREPLICATION PASSWORD %L IN ROLE ductus_auth',$1::text,$2::text) AS ddl`,
    [authLogin, password],
  );
  await admin.query(rows[0]!.ddl);
  const authUrl = new URL(ADMIN_URL);
  authUrl.username = authLogin;
  authUrl.password = password;
  vi.stubEnv("AUTH_DATABASE_URL", authUrl.href);
  const baseLayers = createLayers({
    expectedOrigin: null,
    ...createOperatorPolicyFor({ withActor: policyWithActor }, env),
    operatorRefusalRedirect: apsSignInRefusalRedirect(apsEnv),
    rateLimiter: createRateLimiter({
      limits: { ...DEFAULT_RATE_LIMITS, login: { perIp: 120, perAccount: null } },
      sessionTokenOf: (request) => sessionTokenFromCookie(request.headers.cookie),
    }),
  });
  let originCheck = baseLayers.originCheck;
  // Bind the production WebAuthn handlers after port 0 chooses the origin;
  // only routing is delayed, never a credential or authority decision.
  let webauthn: Route[] = [];
  const lateRoutes = createWebAuthnRoutesFor(databases.main, "http://localhost").map(
    (route, index) => ({
      ...route,
      handle: ((req, res) => webauthn[index]!.handle(req, res)) as Route["handle"],
    }),
  );
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases,
    layers: { ...baseLayers, originCheck: (req, res) => originCheck(req, res) },
    routes: [
      ...createAuthRoutes(env),
      ...lateRoutes,
      ...createInfrastructurePermissionRoutesFor(databases.main),
      createMeRouteFor(databases.main),
      createOpsApsSignInRoute({ env: apsEnv }),
      createInternalOperatorSignInRoute({ env: apsEnv }),
    ],
  });
  origin = `http://localhost:${server.port}`;
  originCheck = createLayers({ expectedOrigin: origin }).originCheck;
  webauthn = createWebAuthnRoutesFor(databases.main, origin);
  key = createSoftwareAuthenticator({ rpId: "localhost", origin });
  provider = createServer();
  await new Promise<void>((done) => provider.listen(0, "127.0.0.1", done));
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
  await admin.query("INSERT INTO identity.institution (id,slug,aai_home_org) VALUES ($1,$2,$3)", [
    institution,
    `ops-${suffix}`,
    domain,
  ]);
  await admin.query(
    "INSERT INTO identity.institution_issuer (institution_id,oidc_issuer) VALUES ($1,$2)",
    [institution, issuer],
  );
  for (const name of ["operator", "recipient"]) {
    const token = await signIn(name);
    const found = await admin.query<{ id: string }>(
      "SELECT id FROM identity.user_account WHERE institution_id=$1 AND hr_edu_person_unique_id=$2",
      [institution, `${name}@${domain}`],
    );
    if (name === "operator") {
      operator = found.rows[0]!.id;
      await register(token, key);
      expect((await api("auth/webauthn/assertion", token, await assertion(token))).status).toBe(
        204,
      );
      expect((await ops(token)).status).toBe(403);
    } else recipient = found.rows[0]!.id;
    expect((await api("auth/logout", token, {})).status).toBe(303);
  }
  await admin.query(
    "INSERT INTO identity.platform_operator (user_id,institution_id) VALUES ($1,$2)",
    [operator, institution],
  );
  await admin.query(
    "SELECT institution.appoint_institution_admin($1,'Synthetic operator integration request')",
    [recipient],
  );
  await admin.query("INSERT INTO identity.app_admin (user_id,institution_id) VALUES ($1,$2)", [
    recipient,
    institution,
  ]);
}, 60_000);

afterEach(async () => {
  afterPolicyRead = undefined;
  await admin.query("UPDATE identity.platform_operator SET revoked_at=NULL WHERE user_id=$1", [
    operator,
  ]);
  await admin.query("UPDATE identity.webauthn_credential SET revoked_at=NULL WHERE user_id=$1", [
    operator,
  ]);
});

afterAll(async () => {
  await server?.close();
  if (provider) await new Promise<void>((done) => provider.close(() => done()));
  await databases.close();
  vi.unstubAllEnvs();
  const cleaner = await admin.connect();
  try {
    await cleaner.query("BEGIN");
    await cleaner.query("SET LOCAL session_replication_role=replica");
    await cleaner.query(
      "DELETE FROM identity.session_webauthn_confirmation WHERE session_id IN (SELECT id FROM identity.session WHERE institution_id=$1)",
      [institution],
    );
    await cleaner.query("DELETE FROM audit.operator_action_log WHERE operator_id=$1", [operator]);
    for (const table of [
      "identity.operator_aps_code",
      "audit.infrastructure_permission_event",
      "audit.teacher_role_event",
      "identity.infrastructure_permission",
      "identity.platform_operator",
      "identity.app_admin",
      "institution.institution_role",
      "identity.webauthn_credential",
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

describe("OIDC, WebAuthn and the real production operator policy", () => {
  it("requires a session-specific assertion, performs an audited privileged write, then rejects the logged-out cookie", async () => {
    const token = await confirmed();
    const other = await signIn("operator");
    expect((await ops(other)).status).toBe(403);
    const granted = await api("ops/infrastructure-permissions", token, { userId: recipient });
    expect(granted.status).toBe(200);
    expect(
      (
        await admin.query(
          "SELECT count(*)::integer AS n FROM identity.infrastructure_permission WHERE user_id=$1 AND revoked_at IS NULL",
          [recipient],
        )
      ).rows[0]?.n,
    ).toBe(1);
    expect(
      (
        await admin.query(
          "SELECT count(*)::integer AS n FROM audit.infrastructure_permission_event WHERE operator_id=$1 AND user_id=$2 AND kind='granted'",
          [operator, recipient],
        )
      ).rows[0]?.n,
    ).toBe(1);
    expect((await api("auth/logout", token, {})).status).toBe(303);
    expect((await ops(token)).status).toBe(401);
    expect((await api("me", token)).status).toBe(401);
    expect((await api("me", other)).status).toBe(200);
  });

  it("a bad signature and replay cannot mint a confirmation", async () => {
    const token = await signIn("operator");
    const body = await assertion(token);
    const signature = Buffer.from(body.signature, "base64url");
    signature[signature.length - 1] = signature[signature.length - 1]! ^ 1;
    expect(
      (await api("auth/webauthn/assertion", token, { ...body, signature: wire(signature) })).status,
    ).toBe(400);
    expect((await ops(token)).status).toBe(403);
    expect((await api("auth/webauthn/assertion", token, body)).status).toBe(400);
    expect((await ops(token)).status).toBe(403);
    const valid = await assertion(token);
    expect((await api("auth/webauthn/assertion", token, valid)).status).toBe(204);
    expect((await api("auth/webauthn/assertion", token, valid)).status).toBe(400);
  });

  it("an application and institution administrator with real MFA is still not a platform operator", async () => {
    const token = await signIn("recipient");
    const device = createSoftwareAuthenticator({ rpId: "localhost", origin });
    await register(token, device);
    expect(
      (await api("auth/webauthn/assertion", token, await assertion(token, device))).status,
    ).toBe(204);
    expect((await ops(token)).status).toBe(403);
  });

  it("a live unconfirmed peer cannot replace the operator's last revoked key", async () => {
    const peer = await signIn("operator");
    expect((await api("me", peer)).status).toBe(200);
    expect((await ops(peer)).status).toBe(403);
    await admin.query(
      "UPDATE identity.webauthn_credential SET revoked_at=clock_timestamp() WHERE user_id=$1",
      [operator],
    );
    const replacement = createSoftwareAuthenticator({ rpId: "localhost", origin });
    const made = replacement.register(await challenge(peer, "registration"));
    const registration = await api("auth/webauthn/registration", peer, {
      clientDataJSON: wire(made.clientDataJSON),
      authenticatorData: wire(made.authenticatorData),
      credentialId: wire(made.credentialId),
    });
    const confirmation = await api(
      "auth/webauthn/assertion",
      peer,
      await assertion(peer, replacement),
    );
    const access = await ops(peer);
    const { rows } = await admin.query<{ keys: number; proofs: number }>(
      `SELECT (SELECT count(*)::integer FROM identity.webauthn_credential
                WHERE credential_id=$1) AS keys,
              (SELECT count(*)::integer FROM identity.session_webauthn_confirmation f
                 JOIN identity.session s ON s.id=f.session_id
                WHERE s.token_hash=sha256(convert_to($2,'UTF8'))) AS proofs`,
      [replacement.credentialId, peer],
    );
    expect({
      registration: registration.status,
      confirmation: confirmation.status,
      access: access.status,
      ...rows[0],
    }).toEqual({ registration: 403, confirmation: 403, access: 403, keys: 0, proofs: 0 });
    expect((await api("me", peer)).status).toBe(200);
  });

  it("an account never listed as an operator still bootstraps after a revoked ordinary key", async () => {
    const token = await signIn("ordinary-bootstrap");
    const old = createSoftwareAuthenticator({ rpId: "localhost", origin });
    await register(token, old);
    await admin.query(
      "UPDATE identity.webauthn_credential SET revoked_at=clock_timestamp() WHERE credential_id=$1",
      [old.credentialId],
    );
    const replacement = createSoftwareAuthenticator({ rpId: "localhost", origin });
    await register(token, replacement);
    expect(
      (await api("auth/webauthn/assertion", token, await assertion(token, replacement))).status,
    ).toBe(204);
    expect((await ops(token)).status).toBe(403);
  });

  it.each(["proof", "credential", "membership"] as const)(
    "revoking or expiring %s denies the next operator request",
    async (kind) => {
      const token = await confirmed();
      if (kind === "proof")
        await admin.query(
          `UPDATE identity.session_webauthn_confirmation
      SET confirmed_at=clock_timestamp()-interval '16 minutes',expires_at=clock_timestamp()-interval '2 minutes'
      WHERE session_id IN (SELECT id FROM identity.session WHERE token_hash=sha256(convert_to($1,'UTF8')))`,
          [token],
        );
      if (kind === "credential")
        await admin.query(
          "UPDATE identity.webauthn_credential SET revoked_at=clock_timestamp() WHERE credential_id=$1",
          [key.credentialId],
        );
      if (kind === "membership")
        await admin.query(
          "UPDATE identity.platform_operator SET revoked_at=clock_timestamp() WHERE user_id=$1",
          [operator],
        );
      expect((await ops(token)).status).toBe(403);
    },
  );

  it.each(["logout", "absolute", "idle", "membership"] as const)(
    "rechecks %s between the two policy reads",
    async (reason) => {
      const token = await confirmed();
      afterPolicyRead = () =>
        reason === "membership"
          ? admin.query(
              "UPDATE identity.platform_operator SET revoked_at=clock_timestamp() WHERE user_id=$1",
              [operator],
            )
          : admin.query(
              reason === "logout"
                ? "UPDATE identity.session SET closed_at=now(),close_reason='logout' WHERE token_hash=sha256(convert_to($1,'UTF8'))"
                : reason === "absolute"
                  ? "UPDATE identity.session SET created_at=now()-interval '4 hours',expires_at=now()-interval '1 minute' WHERE token_hash=sha256(convert_to($1,'UTF8'))"
                  : "UPDATE identity.session SET created_at=now()-interval '4 hours',last_seen_at=now()-interval '3 hours' WHERE token_hash=sha256(convert_to($1,'UTF8'))",
              [token],
            );
      expect((await ops(token)).status).toBe(reason === "membership" ? 403 : 401);
    },
  );

  it.each(["203.0.113.0/24", undefined])(
    "networks %s keep the operator out, including spoofed forwarding headers",
    async (networks) => {
      const token = await confirmed();
      const closed = await startServer({
        host: "127.0.0.1",
        port: 0,
        databases,
        layers: createLayers({
          expectedOrigin: origin,
          ...createOperatorPolicyFor(databases.main, { OPERATOR_ALLOWED_NETWORKS: networks }),
        }),
        routes: [
          ...createInfrastructurePermissionRoutesFor(databases.main),
          createMeRouteFor(databases.main),
        ],
      });
      try {
        const target = `http://127.0.0.1:${closed.port}`;
        expect(
          (
            await api("ops/infrastructure-permissions", token, undefined, target, {
              "x-forwarded-for": "203.0.113.42",
            })
          ).status,
        ).toBe(403);
        expect((await api("me", token, undefined, target)).status).toBe(200);
      } finally {
        await closed.close();
      }
    },
  );
});

// ARH-S7c: the one-time code over HTTP on both sides, with the production
// ports: issued over the application login, redeemed over the ductus_auth one.
describe("the operator's one-time code for Aplication_server", () => {
  /** A browser navigation; fetch() would overwrite Sec-Fetch-Mode with "cors". */
  const navigate = (token: string, state: string) =>
    new Promise<{ status: number | undefined; location: string | undefined }>((done, fail) => {
      httpRequest(
        `${origin}/api/v1/ops/aps-prijava?state=${state}`,
        {
          headers: { cookie: `${SESSION_COOKIE_NAME}=${token}`, "sec-fetch-mode": "navigate" },
          agent: false,
        },
        (res) => {
          res.resume();
          res.on("end", () => done({ status: res.statusCode, location: res.headers.location }));
        },
      )
        .on("error", fail)
        .end();
    });
  /** A state and its code, issued to the session `token`. */
  async function issue(token: string) {
    const state = randomBytes(32).toString("base64url");
    const answer = await navigate(token, state);
    expect(answer.status).toBe(303);
    const target = new URL(answer.location!);
    expect(target.origin + target.pathname).toBe(APS_RETURN);
    expect(target.searchParams.get("state")).toBe(state);
    const code = target.searchParams.get("code")!;
    expect(code).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    return { code, state };
  }
  // As Aplication_server sends it: no cookie and no Origin, only the token.
  const redeem = (body: { code: string; state: string }, bearer = APS_TOKEN) =>
    fetch(`${origin}/internal/v1/operator-prijava/iskoristi`, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const outcomes = async () =>
    (
      await admin.query<{ outcome: string }>(
        "SELECT outcome FROM audit.operator_action_log WHERE operator_id=$1 AND action='sign_in' ORDER BY occurred_at,id",
        [operator],
      )
    ).rows.map((row) => row.outcome);

  it("is issued to a confirmed operator and redeemed once over the ductus_auth login", async () => {
    const before = (await outcomes()).length;
    const pair = await issue(await confirmed());
    expect((await outcomes()).length).toBe(before);
    expect((await redeem(pair, "x".repeat(64))).status).toBe(401);
    const answer = await redeem(pair);
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as Record<string, string>;
    expect(Object.keys(body).sort()).toEqual(["fido2PotvrdenoU", "istjece", "subjekt", "uloga"]);
    expect(body).toMatchObject({ subjekt: operator, uloga: "operator" });
    const confirmedAt = Date.parse(body.fido2PotvrdenoU!);
    expect(Date.now() - confirmedAt).toBeLessThan(60_000);
    expect(Date.parse(body.istjece!)).toBeGreaterThan(Date.now());
    expect((await redeem(pair)).status).toBe(410);
    // Only the redemption is recorded, its success and its refusal; the issue is not.
    expect((await outcomes()).slice(before)).toEqual(["succeeded", "refused"]);
    // The redemption ran over the login this file made, a plain ductus_auth member.
    const { rows } = await admin.query<{ n: number }>(
      `SELECT count(*)::integer AS n FROM pg_stat_activity
        WHERE usename=$1 AND query LIKE '%identity.operator_aps_code_redeem%'`,
      [authLogin],
    );
    expect(rows[0]?.n).toBeGreaterThan(0);
  });

  it("a session without the security key gets no code", async () => {
    const token = await signIn("operator");
    expect(await navigate(token, "s".repeat(43))).toEqual({
      status: 303,
      location: `${APS_RETURN}?error=second_factor_required`,
    });
  });

  it("a key used more than 15 minutes ago gets no code but the reason", async () => {
    const token = await confirmed();
    await admin.query(
      `UPDATE identity.session_webauthn_confirmation SET confirmed_at=clock_timestamp()-interval '16 minutes',
              expires_at=clock_timestamp()-interval '2 minutes'
        WHERE session_id IN (SELECT id FROM identity.session WHERE token_hash=sha256(convert_to($1,'UTF8')))`,
      [token],
    );
    expect(await navigate(token, "s".repeat(43))).toEqual({
      status: 303,
      location: `${APS_RETURN}?error=second_factor_required`,
    });
  });

  it("concurrent redemptions: one 200, every other 410", async () => {
    const before = (await outcomes()).length;
    const pair = await issue(await confirmed());
    // The row is held until every connection of the auth pool waits for it, so
    // the redemptions truly meet on the row: a function that read first and
    // wrote later would let more than one through.
    const AUTH_POOL = 2;
    const holder = await admin.connect();
    let answers: Response[];
    try {
      await holder.query("BEGIN");
      const held = await holder.query(
        "SELECT 1 FROM identity.operator_aps_code WHERE code_hash=sha256(convert_to($1,'UTF8')) FOR UPDATE",
        [pair.code],
      );
      expect(held.rowCount).toBe(1);
      const sent = Array.from({ length: 8 }, () => redeem(pair));
      await vi.waitFor(
        async () => {
          const { rows } = await admin.query<{ n: number }>(
            `SELECT count(*)::integer AS n FROM pg_stat_activity
              WHERE usename=$1 AND state='active' AND wait_event_type='Lock'
                AND query LIKE '%identity.operator_aps_code_redeem%'`,
            [authLogin],
          );
          expect(rows[0]?.n).toBe(AUTH_POOL);
        },
        { timeout: 5_000, interval: 20 },
      );
      await holder.query("COMMIT");
      answers = await Promise.all(sent);
    } finally {
      await holder.query("ROLLBACK");
      holder.release();
    }
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, ...Array(7).fill(410)]);
    expect((await outcomes()).slice(before).sort()).toEqual([
      ...Array(7).fill("refused"),
      "succeeded",
    ]);
  });

  it("another state spends the code", async () => {
    const pair = await issue(await confirmed());
    expect((await redeem({ ...pair, state: "s".repeat(43) })).status).toBe(410);
    expect((await redeem(pair)).status).toBe(410);
  });

  it.each(["membership", "credential", "logout"] as const)(
    "%s withdrawn between issue and redemption: 410, and the code stays spent",
    async (kind) => {
      const token = await confirmed();
      const pair = await issue(token);
      const set = async (value: string) => {
        if (kind === "membership")
          await admin.query(
            `UPDATE identity.platform_operator SET revoked_at=${value} WHERE user_id=$1`,
            [operator],
          );
        else
          await admin.query(
            `UPDATE identity.webauthn_credential SET revoked_at=${value} WHERE credential_id=$1`,
            [key.credentialId],
          );
      };
      if (kind === "logout") expect((await api("auth/logout", token, {})).status).toBe(303);
      else await set("clock_timestamp()");
      expect((await redeem(pair)).status).toBe(410);
      if (kind !== "logout") await set("NULL");
      expect((await redeem(pair)).status).toBe(410);
    },
  );
});
