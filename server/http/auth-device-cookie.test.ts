import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createOidcClient, loadAuthConfig } from "../external/srce-auth/index.ts";
import { finishLogin, LOGIN_COOKIE_NAME, startLogin, type AuthDeps } from "./auth-flow.ts";
import {
  DEVICE_COOKIE_MAX_AGE_SECONDS,
  DEVICE_COOKIE_NAME,
  hashSessionToken,
  SESSION_COOKIE_NAME,
} from "../session/index.ts";

import {
  CLIENT_ID,
  CLIENT_SECRET,
  createTestIdp,
  ISSUER,
} from "../../test-support/test-idp/index.ts";

// KONZ-UREDJAJ-TRAJNI-SRV: the device cookie at login. The database decides
// whether a presented value is its own (pgTAP 345); here only what the login
// sends and sets. Values are invented.
const APP = "https://ductus.test";
const config = loadAuthConfig({
  NODE_ENV: "test",
  DUCTUS_AUTH_PROVIDER: "fake-oidc",
  OIDC_ISSUER: ISSUER,
  OIDC_CLIENT_ID: CLIENT_ID,
  OIDC_CLIENT_SECRET: CLIENT_SECRET,
  OIDC_REDIRECT_URI: `${APP}/api/v1/auth/callback`,
});
const EXPIRES = new Date("2030-01-01T12:00:00Z");
const ISSUED = "d".repeat(43);

let idp: ReturnType<typeof createTestIdp>;
let deps: AuthDeps & { openSession: ReturnType<typeof vi.fn> };

beforeEach(() => {
  idp = createTestIdp();
  deps = {
    config,
    oidc: createOidcClient(config, idp.fetch),
    openSession: vi.fn(async () => ({ ok: true as const, expires: EXPIRES, deviceKept: false })),
    closeSession: vi.fn(async () => true),
    closeAllSessions: vi.fn(async () => undefined),
  };
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const cookieValue = (header: string) => header.slice(header.indexOf("=") + 1, header.indexOf(";"));
function setCookies(response: Response): Map<string, string> {
  return new Map(response.headers.getSetCookie().map((c) => [c.slice(0, c.indexOf("=")), c]));
}

async function login(extraCookie?: string) {
  const started = await startLogin(new Request(`${APP}/api/v1/auth/login`), deps);
  const attempt = setCookies(started).get(LOGIN_COOKIE_NAME)!;
  const cookie = [`${LOGIN_COOKIE_NAME}=${cookieValue(attempt)}`, extraCookie]
    .filter(Boolean)
    .join("; ");
  const authorize = new URL(started.headers.get("location")!);
  return finishLogin(
    new Request(idp.approve(authorize, `${APP}/api/v1/auth/callback`), { headers: { cookie } }),
    deps,
  );
}

describe("device cookie at login", () => {
  it("issues a fresh value without one, sends its hash and sets it for 400 days", async () => {
    const response = await login();
    const input = deps.openSession.mock.calls[0]![0];
    expect(input.presentedDeviceHash).toBeNull();
    const header = setCookies(response).get(DEVICE_COOKIE_NAME)!;
    expect(header).toBe(
      `${DEVICE_COOKIE_NAME}=${cookieValue(header)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${DEVICE_COOKIE_MAX_AGE_SECONDS}`,
    );
    expect(DEVICE_COOKIE_MAX_AGE_SECONDS).toBe(34_560_000);
    expect(cookieValue(header)).toMatch(/^[A-Za-z0-9_-]{43}$/u);
    expect(hashSessionToken(cookieValue(header)).equals(input.newDeviceHash)).toBe(true);
    // Not the session token, and not derived from it.
    const session = cookieValue(setCookies(response).get(SESSION_COOKIE_NAME)!);
    expect(cookieValue(header)).not.toBe(session);
  });

  it("confirms the presented value when the database kept it", async () => {
    deps.openSession.mockResolvedValueOnce({ ok: true, expires: EXPIRES, deviceKept: true });
    const response = await login(`${DEVICE_COOKIE_NAME}=${ISSUED}`);
    const input = deps.openSession.mock.calls[0]![0];
    expect(hashSessionToken(ISSUED).equals(input.presentedDeviceHash)).toBe(true);
    expect(cookieValue(setCookies(response).get(DEVICE_COOKIE_NAME)!)).toBe(ISSUED);
  });

  it("replaces a presented value the database did not keep", async () => {
    const response = await login(`${DEVICE_COOKIE_NAME}=${ISSUED}`);
    const input = deps.openSession.mock.calls[0]![0];
    const set = cookieValue(setCookies(response).get(DEVICE_COOKIE_NAME)!);
    expect(set).not.toBe(ISSUED);
    expect(hashSessionToken(set).equals(input.newDeviceHash)).toBe(true);
  });

  it("presents nothing for two values or a malformed one", async () => {
    await login(`${DEVICE_COOKIE_NAME}=${ISSUED}; ${DEVICE_COOKIE_NAME}=${"e".repeat(43)}`);
    await login(`${DEVICE_COOKIE_NAME}=${ISSUED}x`);
    await login(`${DEVICE_COOKIE_NAME}="${ISSUED}"`);
    for (const [input] of deps.openSession.mock.calls) {
      expect(input.presentedDeviceHash).toBeNull();
    }
  });

  it("sets no device cookie when the login is refused", async () => {
    deps.openSession.mockResolvedValueOnce({ ok: false, reason: "refused" });
    const response = await login(`${DEVICE_COOKIE_NAME}=${ISSUED}`);
    expect(setCookies(response).has(DEVICE_COOKIE_NAME)).toBe(false);
    expect(setCookies(response).has(SESSION_COOKIE_NAME)).toBe(false);
  });

  it("sets no device cookie when the session cannot be opened", async () => {
    deps.openSession.mockRejectedValueOnce(Object.assign(new Error("down"), { code: "57P01" }));
    const response = await login();
    expect(setCookies(response).has(DEVICE_COOKIE_NAME)).toBe(false);
  });
});
