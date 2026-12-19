// Login over real HTTP against the fake OIDC provider in each of its four
// modes (S-1E-a, DAN-808; docs/PLAN.md (removed; rev. fd0002ef), test table: "četiri načina lažnog
// OIDC-a"): success, refuse, expired and unavailable. The server runs the
// real pipeline, router and login routes; only the database ports are in
// memory. Accounts and values are invented (D-09: the fake provider runs
// only here, under NODE_ENV=test).
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

import { afterEach, describe, expect, it, vi } from "vitest";

import { ROUTES } from "../contracts/index.ts";
import type { OpenSessionInput, OwnSessionDevice } from "../database/index.ts";
import { createOidcClient, loadAuthConfig } from "../external/srce-auth/index.ts";
import { hashSessionToken, SESSION_COOKIE_NAME } from "../session/index.ts";

import { createFakeOidc, type FakeOidcMode } from "../../packages/test-fakes/oidc/index.ts";
import { createAuthRoutes } from "./auth.ts";
import { type AuthDeps, LOGIN_COOKIE_NAME, SIGNED_OUT_COOKIE_NAME } from "./auth-flow.ts";
import { createDatabases } from "./databases.ts";
import { sendHtmlProblem } from "./problem.ts";
import { createLayers, type Layers } from "./pipeline.ts";
import { type Running, startServer } from "./start.ts";

const EXPIRES = new Date("2030-01-01T12:00:00Z");
const OIDC_ISSUED_AT_MS = Date.parse("2026-11-25T12:00:00.000Z");
const OIDC_EXPIRES_AT_MS = OIDC_ISSUED_AT_MS + 1_000; // One-second TTL in expired mode.

let app: Running | undefined;
let provider: Server | undefined;
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await app?.close();
  if (provider) await new Promise<void>((done) => provider?.close(() => done()));
  app = undefined;
  provider = undefined;
});

type Stack = {
  origin: string;
  opened: OpenSessionInput[];
  /** SRV-SESIJE-UREDAJ-PRIJAVA: every device the login noted, with its session token. */
  noted: [string, OwnSessionDevice][];
  closed: string[];
  logged: string[];
};

/**
 * The server first (its port names the callback), then the provider that
 * knows that callback. `userinfoAtMs` freezes Date for the app and provider
 * during issuance and explicitly sets the time of the real /me request.
 * Network I/O and timers still run normally.
 * `checkOrigin` gives the origin check of POST routes the server's own
 * origin (the sign-out tests); every other test keeps `expectedOrigin: null`.
 */
async function stack(
  mode: FakeOidcMode,
  { checkOrigin = false, userinfoAtMs }: { checkOrigin?: boolean; userinfoAtMs?: number } = {},
): Promise<Stack> {
  if (userinfoAtMs !== undefined) {
    vi.useFakeTimers({ toFake: ["Date"], now: OIDC_ISSUED_AT_MS });
  }
  const opened: OpenSessionInput[] = [];
  const noted: [string, OwnSessionDevice][] = [];
  const closed: string[] = [];
  const logged: string[] = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "log").mockImplementation(() => undefined);
  const env: Record<string, string | undefined> = { NODE_ENV: "test" };
  const load = (): AuthDeps => {
    const config = loadAuthConfig(env);
    const fetchAtUserinfoTime: typeof fetch = (input, init) => {
      if (userinfoAtMs !== undefined) {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname === "/me") vi.setSystemTime(userinfoAtMs);
      }
      return fetch(input, init);
    };
    return {
      config,
      oidc: createOidcClient(config, fetchAtUserinfoTime),
      openSession: async (input) => {
        opened.push(input);
        return { ok: true, expires: EXPIRES };
      },
      closeSession: async (token) => {
        closed.push(token);
        return true;
      },
      closeAllSessions: async () => undefined,
      noteDevice: async (token, device) => {
        noted.push([token, device]);
        return true;
      },
    };
  };
  // The server listens on port 0 and the system names the port, so no port
  // is probed and then bound. The origin check is built once that port is
  // known; the pipeline calls it through `originCheck` below, and no request
  // reaches it before then.
  const base = createLayers({ expectedOrigin: null });
  let originCheck = base.originCheck;
  const layers: Layers = { ...base, originCheck: (req, res) => originCheck(req, res) };
  app = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers,
    databases: createDatabases(),
    routes: createAuthRoutes(env, load),
  });
  const origin = `http://127.0.0.1:${app.port}`;
  if (checkOrigin) originCheck = createLayers({ expectedOrigin: origin }).originCheck;
  const callback = `${origin}/api/v1/auth/callback`;

  const server = createServer();
  provider = server;
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const fake = createFakeOidc({
    issuer,
    redirectUris: [callback],
    postLogoutRedirectUris: [`${origin}/`],
    backchannelLogoutUri: `${origin}/api/v1/auth/backchannel-logout`,
    mode,
  });
  server.on("request", (req: IncomingMessage, res: ServerResponse) =>
    fake.emit("request", req, res),
  );
  Object.assign(env, {
    DUCTUS_AUTH_PROVIDER: "fake-oidc",
    OIDC_ISSUER: issuer,
    OIDC_CLIENT_ID: "ductus-local",
    OIDC_CLIENT_SECRET: "ductus-local-only",
    OIDC_REDIRECT_URI: callback,
  });
  return { origin, opened, noted, closed, logged };
}

/** A browser reduced to what the flow needs: one cookie jar and manual redirects. */
function browser() {
  const jar = new Map<string, string>();
  const get = async (
    url: string,
    init: { method?: string; form?: Record<string, string>; headers?: Record<string, string> } = {},
  ) => {
    const response = await fetch(url, {
      method: init.method ?? "GET",
      redirect: "manual",
      headers: {
        cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
        ...(init.form ? { "content-type": "application/x-www-form-urlencoded" } : {}),
        ...init.headers,
      },
      ...(init.form ? { body: new URLSearchParams(init.form).toString() } : {}),
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair = ""] = cookie.split(";");
      const at = pair.indexOf("=");
      const name = pair.slice(0, at);
      if (/Max-Age=0|expires=Thu, 01 Jan 1970/iu.test(cookie)) jar.delete(name);
      else jar.set(name, pair.slice(at + 1));
    }
    return response;
  };
  return { get, jar };
}

function location(response: Response, base: string): string {
  const target = response.headers.get("location");
  if (target === null) throw new Error(`no redirect (${response.status})`);
  return new URL(target, base).href;
}

/** Login on the server, the account form on the provider, and back: the callback answer. */
async function signIn(
  origin: string,
  account = "demo-student",
  callbackHeaders: Record<string, string> = {},
) {
  const b = browser();
  const start = await b.get(`${origin}/api/v1/auth/login?returnTo=/aplikacija/radovi`);
  expect(start.status).toBe(303);
  expect(b.jar.has(LOGIN_COOKIE_NAME)).toBe(true);
  const authorize = location(start, origin);
  const interaction = location(await b.get(authorize), authorize);
  const resume = location(
    await b.get(`${interaction}/login`, { method: "POST", form: { account } }),
    interaction,
  );
  const back = location(await b.get(resume), resume);
  expect(back.startsWith(`${origin}/api/v1/auth/callback?`)).toBe(true);
  return { answer: await b.get(back, { headers: callbackHeaders }), jar: b.jar, browser: b };
}

/**
 * A failed login (STU-R01): a 303 to the sign-in page with the contract's
 * code, no cache, no session cookie, and no value from the provider or the
 * request in the logs.
 */
async function expectFailureRedirect(
  answer: Response,
  code: "login_failed" | "provider_unavailable",
  origin: string,
  logged: string[],
) {
  expect(answer.status).toBe(303);
  expect(answer.headers.get("location")).toBe(`${origin}/aplikacija/prijava?greska=${code}`);
  expect(answer.headers.get("cache-control")).toBe("no-store");
  const cookies = answer.headers.getSetCookie();
  expect(cookies.some((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`))).toBe(false);
  expect(await answer.text()).toBe("");
  // Logs carry a stage and a code, never a value from the provider or the request.
  expect(logged.join("\n")).not.toMatch(/demo-student|code=|state=/u);
  return cookies;
}

describe("login against the fake OIDC provider in each of its modes", () => {
  it("success: opens one session and sets its __Host- cookie for the token it hashed", async () => {
    const { origin, opened, closed } = await stack("success");
    const { answer, jar } = await signIn(origin);
    expect(answer.status).toBe(303);
    expect(answer.headers.get("location")).toBe(`${origin}/aplikacija/radovi`);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const cookies = answer.headers.getSetCookie();
    expect(cookies).toContain(
      `${LOGIN_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
    );
    const session = cookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`));
    expect(session).toBe(
      `${SESSION_COOKIE_NAME}=${jar.get(SESSION_COOKIE_NAME)}; Path=/; HttpOnly; Secure; SameSite=Lax; Expires=${EXPIRES.toUTCString()}`,
    );
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({ subject: "demo-student", teacherEligible: false });
    expect(opened[0]?.tokenHash).toEqual(hashSessionToken(jar.get(SESSION_COOKIE_NAME) ?? ""));
    expect(closed).toEqual([]);
  });

  // SRV-SESIJE-UREDAJ-PRIJAVA: through createAuthRoutes and its webRequest, so
  // the User-Agent of the HTTP callback reaches the note (not only finishLogin).
  it("success: the callback's User-Agent notes the rough device of the new session", async () => {
    const { origin, noted } = await stack("success");
    const { answer, jar } = await signIn(origin, "demo-student", {
      "user-agent": "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0",
    });
    expect(answer.status).toBe(303);
    expect(noted).toEqual([
      [jar.get(SESSION_COOKIE_NAME), { browser: "firefox", platform: "linux" }],
    ]);
  });

  it("refuse: access_denied ends on the sign-in page as login_failed, with no session", async () => {
    const { origin, opened, logged } = await stack("refuse");
    const { answer, jar } = await signIn(origin);
    const cookies = await expectFailureRedirect(answer, "login_failed", origin, logged);
    expect(cookies).toEqual([
      `${LOGIN_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
    ]);
    expect(jar.has(LOGIN_COOKIE_NAME)).toBe(false);
    expect(opened).toEqual([]);
    expect(logged.some((line) => line.startsWith("login failed verify"))).toBe(true);
  });

  it("expired: tokens past their lifetime when used end on the 400 page, with no session", async () => {
    const { origin, opened, logged } = await stack("expired", { userinfoAtMs: OIDC_EXPIRES_AT_MS });
    const { answer } = await signIn(origin, "demo-teacher");
    // Refused where the tokens are used (userinfo answers 401), not anywhere earlier.
    const cookies = await expectFailureRedirect(answer, "login_failed", origin, logged);
    expect(cookies).toEqual([
      `${LOGIN_COOKIE_NAME}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
    ]);
    // The userinfo challenge for an expired access token, not any other 400.
    expect(logged).toContain(
      "login failed verify WWWAuthenticateChallengeError:OAUTH_WWW_AUTHENTICATE_CHALLENGE",
    );
    expect(opened).toEqual([]);
  });

  it("unavailable: the login itself ends on the sign-in page as provider_unavailable, with no attempt cookie", async () => {
    const { origin, opened, logged } = await stack("unavailable");
    const answer = await fetch(`${origin}/api/v1/auth/login`, { redirect: "manual" });
    const cookies = await expectFailureRedirect(answer, "provider_unavailable", origin, logged);
    expect(cookies).toEqual([]);
    expect(opened).toEqual([]);
  });
});

describe("the login routes over HTTP", () => {
  it("come from the contract, and answer another method 405 with Allow: GET", async () => {
    const { origin } = await stack("success");
    const ids = ROUTES.filter((r) => r.path.startsWith("/api/v1/auth/") && r.method === "GET");
    // IDE-2FA-SRV-RUTE: the second factor state is a read for a signed-in session, not a login route.
    expect(ids.map((r) => r.id).sort()).toEqual([
      "auth.callback.get",
      "auth.login.get",
      "auth.second-factor.get",
    ]);
    for (const path of ["/api/v1/auth/login", "/api/v1/auth/callback"]) {
      const head = await fetch(`${origin}${path}`, { method: "HEAD" });
      expect(head.status, path).toBe(405);
      expect(head.headers.get("allow")).toBe("GET");
    }
  });

  it("build the callback URL from the configuration, never from Host", async () => {
    const { origin, opened } = await stack("success");
    const b = browser();
    const start = await b.get(`${origin}/api/v1/auth/login?returnTo=/aplikacija/radovi`);
    const authorize = location(start, origin);
    const interaction = location(await b.get(authorize), authorize);
    const resume = location(
      await b.get(`${interaction}/login`, { method: "POST", form: { account: "demo-student" } }),
      interaction,
    );
    const back = location(await b.get(resume), resume);
    // The callback arrives with a forged Host; the provider redeems the code
    // only for the configured redirect URI, and the browser goes back to the
    // configured origin.
    const answer = await fetch(back, {
      redirect: "manual",
      headers: {
        host: "attacker.invalid",
        cookie: [...b.jar].map(([name, value]) => `${name}=${value}`).join("; "),
      },
    });
    expect(answer.status).toBe(303);
    expect(answer.headers.get("location")).toBe(`${origin}/aplikacija/radovi`);
    expect(opened).toHaveLength(1);
  });

  it("a callback replayed after a login opens no second session", async () => {
    const { origin, opened } = await stack("success");
    const b = browser();
    const start = await b.get(`${origin}/api/v1/auth/login`);
    const authorize = location(start, origin);
    const interaction = location(await b.get(authorize), authorize);
    const resume = location(
      await b.get(`${interaction}/login`, { method: "POST", form: { account: "demo-student" } }),
      interaction,
    );
    const back = location(await b.get(resume), resume);
    expect((await b.get(back)).status).toBe(303);
    const replay = await b.get(back);
    expect(replay.status).toBe(303);
    expect(replay.headers.get("location")).toBe(`${origin}/aplikacija/prijava?greska=login_failed`);
    expect(opened).toHaveLength(1);
  });

  it("expired, used at once: the same mode signs in, so only the lifetime refuses above", async () => {
    const { origin, opened } = await stack("expired", { userinfoAtMs: OIDC_EXPIRES_AT_MS - 1 });
    const { answer } = await signIn(origin, "demo-teacher");
    expect(answer.status).toBe(303);
    expect(opened).toHaveLength(1);
  });
});

// INT-20b: signing out of Ductura also ends the session at the provider, and
// the first login after it asks the provider to sign in again.
describe("signing out against the fake OIDC provider", () => {
  type Browser = ReturnType<typeof browser>;
  const signOut = (b: Browser, origin: string) =>
    b.get(`${origin}/api/v1/auth/logout`, {
      method: "POST",
      headers: { origin, "sec-fetch-site": "same-origin" },
    });
  /** Starts a login; the authorize URL and where the provider sends the browser from it. */
  async function startAgain(b: Browser, origin: string) {
    const start = await b.get(`${origin}/api/v1/auth/login`);
    expect(start.status).toBe(303);
    const authorize = new URL(location(start, origin));
    const next = location(await b.get(authorize.href), authorize.href);
    return { authorize, next };
  }
  const silent = (origin: string, next: string) =>
    next.startsWith(`${origin}/api/v1/auth/callback?`);

  it("signing in twice without a sign-out is silent the second time", async () => {
    const { origin } = await stack("success");
    const { answer, browser: b } = await signIn(origin);
    expect(answer.status).toBe(303);
    const { authorize, next } = await startAgain(b, origin);
    expect(authorize.searchParams.has("prompt")).toBe(false);
    expect(silent(origin, next)).toBe(true);
  });

  it("the sign-out goes on to end the provider session, so the next login asks again", async () => {
    const { origin, closed } = await stack("success", { checkOrigin: true });
    const { browser: b, issuer } = await signedIn(origin);
    const out = await signOut(b, origin);
    expect(out.status).toBe(303);
    expect(closed).toHaveLength(1);
    const end = new URL(location(out, origin));
    expect(end.origin).toBe(issuer);
    expect(end.searchParams.get("post_logout_redirect_uri")).toBe(`${origin}/`);
    expect(end.searchParams.get("client_id")).toBe("ductus-local");

    // The provider's confirmation page, answered as its own script would.
    const page = await b.get(end.href);
    const html = await page.text();
    const action = /<form[^>]*action="([^"]+)"/u.exec(html)?.[1];
    expect(action).toBeDefined();
    const inputs = Object.fromEntries(
      [...html.matchAll(/<input[^>]*name="([^"]+)"[^>]*value="([^"]*)"/gu)].map((m) => [
        m[1]!,
        m[2]!,
      ]),
    );
    let step = await b.get(new URL(action!, issuer).href, {
      method: "POST",
      form: { ...inputs, logout: "yes" },
    });
    let target = location(step, issuer);
    while (target.startsWith(issuer)) {
      step = await b.get(target);
      target = location(step, issuer);
    }
    expect(target).toBe(`${origin}/`);

    // INT-20d: without the sign-out mark, so that what asks again is the
    // provider whose session ended, not the prompt=login the mark adds.
    expect(b.jar.get(SIGNED_OUT_COOKIE_NAME)).toBe("1");
    b.jar.delete(SIGNED_OUT_COOKIE_NAME);
    const { authorize, next } = await startAgain(b, origin);
    expect(authorize.searchParams.has("prompt")).toBe(false);
    expect(authorize.searchParams.has("max_age")).toBe(false);
    expect(silent(origin, next)).toBe(false);
    expect(new URL(next).pathname).toMatch(/^\/interaction\//u);
  });

  it("a sign-out that never reaches the provider still makes the next login ask again, once", async () => {
    const { origin, opened } = await stack("success", { checkOrigin: true });
    const { browser: b } = await signedIn(origin);
    // INT-20e: the login attempt signedIn left in the jar goes with the sign-out.
    expect(b.jar.has(LOGIN_COOKIE_NAME)).toBe(true);
    expect((await signOut(b, origin)).status).toBe(303);
    expect(b.jar.has(LOGIN_COOKIE_NAME)).toBe(false);

    const { authorize, next } = await startAgain(b, origin);
    expect(authorize.searchParams.getAll("prompt")).toEqual(["login"]);
    expect(authorize.searchParams.getAll("max_age")).toEqual(["0"]);
    expect(silent(origin, next)).toBe(false);
    const resume = location(
      await b.get(`${next}/login`, { method: "POST", form: { account: "demo-student" } }),
      next,
    );
    const back = location(await b.get(resume), resume);
    const answer = await b.get(back);
    // The callback of this attempt needs an auth_time from after it began
    // (INT-20d); the fake provider sends one, as max_age was asked for.
    expect(answer.status).toBe(303);
    expect(opened).toHaveLength(2);
    expect(b.jar.has(SIGNED_OUT_COOKIE_NAME)).toBe(false);

    // That login cleared the mark: the one after it is silent again.
    const after = await startAgain(b, origin);
    expect(after.authorize.searchParams.has("prompt")).toBe(false);
    expect(silent(origin, after.next)).toBe(true);
  });

  async function signedIn(origin: string) {
    const { answer, browser: b } = await signIn(origin);
    expect(answer.status).toBe(303);
    const start = await b.get(`${origin}/api/v1/auth/login`);
    const issuer = new URL(location(start, origin)).origin;
    return { browser: b, issuer };
  }
});

describe("a login configuration that does not load", () => {
  // Ported from Ductus tests/unit/auth/routes.test.ts at 078c780 ("ends on
  // the neutral page, naming no variable"), over the real routes here.
  it.each([["production"], [undefined]])(
    "D-09: the fake provider with NODE_ENV %s ends on the sign-in page as provider_unavailable, naming no variable",
    async (nodeEnv) => {
      const logged: string[] = [];
      vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(" "));
      });
      const env = {
        NODE_ENV: nodeEnv,
        DUCTUS_AUTH_PROVIDER: "fake-oidc",
        OIDC_ISSUER: "http://127.0.0.1:9400",
        OIDC_CLIENT_ID: "ductus-local",
        OIDC_CLIENT_SECRET: "ductus-local-only",
        OIDC_REDIRECT_URI: "http://127.0.0.1:4000/api/v1/auth/callback",
      };
      app = await startServer({
        host: "127.0.0.1",
        port: 0,
        layers: createLayers({ expectedOrigin: null }),
        databases: createDatabases(),
        routes: createAuthRoutes(env),
      });
      for (const path of ["/api/v1/auth/login", "/api/v1/auth/callback?code=x&state=y"]) {
        const answer = await fetch(`http://127.0.0.1:${app.port}${path}`, { redirect: "manual" });
        expect(answer.status, path).toBe(503);
        expect(answer.headers.get("content-type")).toBe("text/html; charset=utf-8");
        expect(answer.headers.getSetCookie()).toEqual([]);
        const body = await answer.text();
        expect(body).toContain("Prijava preko AAI@EduHr trenutačno ne odgovara.");
        expect(body).not.toMatch(/NODE_ENV|DUCTUS_AUTH_PROVIDER|OIDC_|fake/u);
      }
      expect(logged).toEqual([
        "login failed config AuthConfigError",
        "login failed config AuthConfigError",
      ]);
    },
  );
});

describe("sendHtmlProblem", () => {
  it("answers 500 internal for an error the contract does not give an HTML body", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const login = ROUTES.find((r) => r.id === "auth.login.get");
    if (login === undefined) throw new Error("no auth.login.get");
    app = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: null }),
      databases: createDatabases(),
      routes: [
        {
          contract: login,
          handle: async (_request, response) => {
            response.setHeader("set-cookie", "planted=1");
            sendHtmlProblem(response, { status: 404, code: "not_found", key: "x" }, "<p>x</p>");
          },
        },
      ],
    });
    const answer = await fetch(`http://127.0.0.1:${app.port}/api/v1/auth/login`);
    expect(answer.status).toBe(500);
    expect(answer.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(answer.headers.getSetCookie()).toEqual([]);
    expect(await answer.json()).toMatchObject({ code: "internal" });
  });

  it("drops a cookie the handler set and keeps only the ones it is given", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const login = ROUTES.find((r) => r.id === "auth.login.get");
    const spec = login?.errors.find((e) => e.status === 503);
    if (login === undefined || spec === undefined) throw new Error("no auth.login.get 503");
    app = await startServer({
      host: "127.0.0.1",
      port: 0,
      layers: createLayers({ expectedOrigin: null }),
      databases: createDatabases(),
      routes: [
        {
          contract: login,
          handle: async (_request, response) => {
            response.setHeader("set-cookie", "planted=1");
            response.setHeader("location", "https://elsewhere.invalid/");
            sendHtmlProblem(response, spec, "<p>x</p>", ["kept=; Max-Age=0"]);
          },
        },
      ],
    });
    const answer = await fetch(`http://127.0.0.1:${app.port}/api/v1/auth/login`, {
      redirect: "manual",
    });
    expect(answer.status).toBe(503);
    expect(answer.headers.getSetCookie()).toEqual(["kept=; Max-Age=0"]);
    expect(answer.headers.get("location")).toBeNull();
    expect(answer.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await answer.text()).toBe("<p>x</p>");
  });
});
