// Ported from Ductus tests/unit/auth/flow-logout-all.test.ts at 333e163
// (S-1D-c, DAN-828-1): sign out on every device, against the real
// openid-client and the in-process provider. Every value is invented.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createOidcClient, loadAuthConfig } from "../external/srce-auth/index.ts";
import { type AuthDeps, logout, logoutAll } from "./auth-flow.ts";

import {
  CLIENT_ID,
  CLIENT_SECRET,
  createTestIdp,
  ISSUER,
} from "../../test-support/test-idp/index.ts";

const APP = "https://ductus.test";
const config = loadAuthConfig({
  NODE_ENV: "test",
  DUCTUS_AUTH_PROVIDER: "fake-oidc",
  OIDC_ISSUER: ISSUER,
  OIDC_CLIENT_ID: CLIENT_ID,
  OIDC_CLIENT_SECRET: CLIENT_SECRET,
  OIDC_REDIRECT_URI: `${APP}/api/v1/auth/callback`,
});
const ENDPOINT = `${ISSUER}/session/end`;
const PROVIDER_LOGOUT = `${ENDPOINT}?post_logout_redirect_uri=${encodeURIComponent(`${APP}/`)}&client_id=${CLIENT_ID}`;
const TOKEN = "a".repeat(43);
const SAME_ORIGIN = { "sec-fetch-site": "same-origin", origin: APP };
const CLEARED = "__Host-ductus_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0";
// The sign-out mark (INT-20b): the next login asks the provider to sign in again.
const MARK =
  "__Secure-ductus_signed_out=1; Path=/api/v1/auth; HttpOnly; Secure; SameSite=Lax; Max-Age=43200";
// A login attempt started before the sign-out is dropped with it (INT-20e).
const CLEARED_ATTEMPT = "__Host-ductus_login=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0";

let idp: ReturnType<typeof createTestIdp>;
let deps: AuthDeps & {
  closeSession: ReturnType<typeof vi.fn>;
  closeAllSessions: ReturnType<typeof vi.fn>;
};
let errors: ReturnType<typeof vi.spyOn>;
let events: string[];

beforeEach(() => {
  idp = createTestIdp();
  idp.state.next = { endSessionEndpoint: ENDPOINT };
  events = [];
  const fetchImpl = (async (...args: Parameters<typeof fetch>) => {
    events.push("provider");
    return idp.fetch(...args);
  }) as typeof fetch;
  deps = {
    config,
    oidc: createOidcClient(config, fetchImpl),
    openSession: vi.fn(),
    closeSession: vi.fn(async () => true),
    closeAllSessions: vi.fn(async () => {
      events.push("close_all");
    }),
  };
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

function post(headers: Record<string, string> = SAME_ORIGIN, cookie: string | null = TOKEN) {
  return logoutAll(
    new Request(`${APP}/api/v1/auth/logout-all`, {
      method: "POST",
      headers:
        cookie === null ? headers : { cookie: `__Host-ductus_session=${cookie}`, ...headers },
    }),
    deps,
  );
}

describe("POST /api/v1/auth/logout-all", () => {
  it.each([
    ["a cross-site origin", { "sec-fetch-site": "cross-site", origin: "https://napadac.test" }],
    ["a foreign origin", { origin: "https://napadac.test" }],
    ["no Origin", { "sec-fetch-site": "same-origin" }],
    ["Origin null", { origin: "null" }],
    ["a same-site but not same-origin fetch", { "sec-fetch-site": "same-site", origin: APP }],
  ])("%s is refused before the database and the provider, the cookie untouched", async (_n, h) => {
    const response = await post(h);
    expect(response.status).toBe(403);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(deps.closeAllSessions).not.toHaveBeenCalled();
    expect(events).toEqual([]);
    expect(errors).toHaveBeenCalledWith("login failed", "logout_all", "cross_origin");
  });

  it("when the database fails, answers 503, keeps the cookie and does not go to the provider", async () => {
    deps.closeAllSessions.mockRejectedValueOnce(
      Object.assign(new Error("down"), { code: "40P01" }),
    );
    const response = await post();
    expect(response.status).toBe(503);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(events).toEqual([]);
    expect(errors.mock.calls).toEqual([["login failed", "logout_all", "Error:40P01"]]);
    expect(await response.text()).not.toContain(TOKEN);
  });

  it.each([
    ["malformed", "nije-token"],
    ["unknown, closed, expired or idle", "b".repeat(43)],
    ["a DEL", `${"c".repeat(42)}\u007f`],
    ["an NBSP", `${"d".repeat(41)}\u00a0e`],
    ["a tab", `${"f".repeat(21)}\t${"g".repeat(21)}`],
  ])("a %s cookie goes to the database and the answer does not tell", async (_n, value) => {
    const withNothing = await post(SAME_ORIGIN, null);
    const response = await post(SAME_ORIGIN, value);
    // Without a cookie no query runs; with one, the database decides.
    expect(deps.closeAllSessions).toHaveBeenCalledExactlyOnceWith(value);
    expect(withNothing.headers.getSetCookie()).toEqual([CLEARED, MARK, CLEARED_ATTEMPT]);
    expect(response.status).toBe(withNothing.status);
    expect(response.headers.get("location")).toBe(withNothing.headers.get("location"));
    expect(response.headers.getSetCookie()).toEqual(withNothing.headers.getSetCookie());
  });

  it("closes every session of the account first, then clears the cookie and goes to the provider", async () => {
    const response = await post();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(PROVIDER_LOGOUT);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(deps.closeAllSessions).toHaveBeenCalledExactlyOnceWith(TOKEN);
    expect(deps.closeSession).not.toHaveBeenCalled();
    expect(events[0]).toBe("close_all");
    expect(events.slice(1).every((event) => event === "provider")).toBe(true);
    expect(response.headers.getSetCookie()).toEqual([CLEARED, MARK, CLEARED_ATTEMPT]);
    expect(JSON.stringify([...response.headers])).not.toContain(TOKEN);
  });

  it("when the provider fails, the local sign-out stands and / follows", async () => {
    idp.state.next = { endSessionEndpoint: ENDPOINT, down: true };
    const response = await post();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${APP}/`);
    expect(deps.closeAllSessions).toHaveBeenCalledWith(TOKEN);
    expect(response.headers.getSetCookie()).toEqual([CLEARED, MARK, CLEARED_ATTEMPT]);
    expect(errors).toHaveBeenCalledWith("login failed", "end_session", expect.any(String));
  });

  it("the same database failure clears the cookie on logout, but not on logout-all", async () => {
    const failure = () => Object.assign(new Error("down"), { code: "57P01" });
    deps.closeSession.mockRejectedValueOnce(failure());
    deps.closeAllSessions.mockRejectedValueOnce(failure());
    const request = (path: string) =>
      new Request(`${APP}${path}`, {
        method: "POST",
        headers: { cookie: `__Host-ductus_session=${TOKEN}`, ...SAME_ORIGIN },
      });
    const one = await logout(request("/api/v1/auth/logout"), deps);
    const all = await logoutAll(request("/api/v1/auth/logout-all"), deps);
    expect(one.status).toBe(303);
    expect(one.headers.getSetCookie()).toEqual([CLEARED, MARK, CLEARED_ATTEMPT]);
    expect(all.status).toBe(503);
    expect(all.headers.getSetCookie()).toEqual([]);
    expect(errors).toHaveBeenCalledWith("login failed", "logout", "Error:57P01");
    expect(errors).toHaveBeenCalledWith("login failed", "logout_all", "Error:57P01");
  });

  // SIG-ODJAVA-SRV: local data is dropped with a sign-out that happened, never with a refusal.
  it("SIG-ODJAVA-SRV: Clear-Site-Data only on the 303, not on 403 or 503; 503 queues no retry", async () => {
    deps.retryClose = vi.fn();
    const signedOut = await post();
    expect(signedOut.status).toBe(303);
    expect(signedOut.headers.get("clear-site-data")).toBe('"storage"');
    const refused = await post({ origin: "https://napadac.test" });
    expect(refused.status).toBe(403);
    expect(refused.headers.get("clear-site-data")).toBeNull();
    deps.closeAllSessions.mockRejectedValueOnce(
      Object.assign(new Error("down"), { code: "ECONNREFUSED" }),
    );
    const unavailable = await post();
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get("clear-site-data")).toBeNull();
    expect(deps.retryClose).not.toHaveBeenCalled();
  });

  it("without a session cookie runs no query and answers the same way", async () => {
    const response = await post(SAME_ORIGIN, null);
    expect(deps.closeAllSessions).not.toHaveBeenCalled();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(PROVIDER_LOGOUT);
    expect(response.headers.getSetCookie()).toEqual([CLEARED, MARK, CLEARED_ATTEMPT]);
  });
});
