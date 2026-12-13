import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createOidcClient, loadAuthConfig } from "../external/srce-auth/index.ts";
import type { SessionDeviceNote } from "../database/index.ts";
import { finishLogin, LOGIN_COOKIE_NAME, startLogin, type AuthDeps } from "./auth-flow.ts";
import { hashSessionToken, SESSION_COOKIE_NAME } from "../session/index.ts";

import {
  CLIENT_ID,
  CLIENT_SECRET,
  createTestIdp,
  ISSUER,
} from "../../test-support/test-idp/index.ts";

// SRV-SESIJE-UREDAJ-PRIJAVA: the login notes the rough device of the new
// session right after openSession, from the callback's User-Agent, with the
// same closed codes as the own sessions list; a failed note never fails the
// login. The real database is in tests/db/login-session-device.integration.test.ts.
// Every value is invented.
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
const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const EDGE_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0";

let idp: ReturnType<typeof createTestIdp>;
let deps: AuthDeps & {
  openSession: ReturnType<typeof vi.fn>;
  noteDevice: ReturnType<typeof vi.fn<SessionDeviceNote>>;
};
let logged: string[];

beforeEach(() => {
  idp = createTestIdp();
  deps = {
    config,
    oidc: createOidcClient(config, idp.fetch),
    openSession: vi.fn(async () => ({ ok: true as const, expires: EXPIRES, deviceKept: false })),
    closeSession: vi.fn(async () => true),
    closeAllSessions: vi.fn(async () => undefined),
    noteDevice: vi.fn<SessionDeviceNote>(async () => true),
  };
  logged = [];
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(" "));
  });
});
afterEach(() => vi.restoreAllMocks());

const cookieValue = (header: string) => header.slice(header.indexOf("=") + 1, header.indexOf(";"));
const setCookie = (response: Response, name: string) =>
  response.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));

async function login(userAgent?: string) {
  const started = await startLogin(new Request(`${APP}/api/v1/auth/login`), deps);
  const attempt = setCookie(started, LOGIN_COOKIE_NAME)!;
  const headers: Record<string, string> = {
    cookie: `${LOGIN_COOKIE_NAME}=${cookieValue(attempt)}`,
  };
  if (userAgent !== undefined) headers["user-agent"] = userAgent;
  const authorize = new URL(started.headers.get("location")!);
  return finishLogin(
    new Request(idp.approve(authorize, `${APP}/api/v1/auth/callback`), { headers }),
    deps,
  );
}

/** The login succeeded: 303 to the app with the session cookie of the token openSession got. */
function signedIn(response: Response): string {
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toMatch(/^https:\/\/ductus\.test\//u);
  const token = cookieValue(setCookie(response, SESSION_COOKIE_NAME)!);
  expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
  const input = deps.openSession.mock.calls[0]![0] as { tokenHash: Buffer };
  expect(hashSessionToken(token).equals(input.tokenHash)).toBe(true);
  return token;
}

describe("the device of a new session at login", () => {
  it("is noted for the new session, before the answer, with the codes of the list", async () => {
    let answered = false;
    deps.noteDevice.mockImplementation(async () => {
      expect(answered).toBe(false);
      return true;
    });
    const response = await login(FIREFOX_LINUX);
    answered = true;
    const token = signedIn(response);
    expect(deps.noteDevice).toHaveBeenCalledTimes(1);
    expect(deps.noteDevice).toHaveBeenCalledWith(token, { browser: "firefox", platform: "linux" });
    expect(deps.openSession.mock.invocationCallOrder[0]).toBeLessThan(
      deps.noteDevice.mock.invocationCallOrder[0]!,
    );
  });

  it("keeps only the family: another browser and system give other codes, nothing more", async () => {
    signedIn(await login(EDGE_WINDOWS));
    const [, device] = deps.noteDevice.mock.calls[0]!;
    expect(device).toStrictEqual({ browser: "edge", platform: "windows" });
    expect(JSON.stringify(deps.noteDevice.mock.calls)).not.toContain("140");
  });

  it("an unknown User-Agent is other/other, as on the list", async () => {
    signedIn(await login("curl-like-agent"));
    expect(deps.noteDevice.mock.calls[0]![1]).toStrictEqual({
      browser: "other",
      platform: "other",
    });
  });

  it.each([
    ["without a User-Agent", undefined],
    ["with an empty one", "   "],
    ["with one longer than the list reads", `Firefox/1 ${"x".repeat(600)}`],
  ])("notes nothing %s, and the login goes on", async (_, agent) => {
    signedIn(await login(agent));
    expect(deps.noteDevice).not.toHaveBeenCalled();
  });

  it("a rejected note never fails the login, and the log has the code alone", async () => {
    deps.noteDevice.mockRejectedValue(
      Object.assign(new Error(`secret ${FIREFOX_LINUX}`), { code: "ZD401" }),
    );
    signedIn(await login(FIREFOX_LINUX));
    const line = logged.find((each) => each.includes("login_device_note_failed"));
    expect(line).toBeDefined();
    expect(line).toContain("ZD401");
    expect(logged.join("\n")).not.toContain("secret");
    expect(logged.join("\n")).not.toContain("Firefox/140");
  });

  it("a note that throws at once never fails the login either", async () => {
    deps.noteDevice.mockImplementation(() => {
      throw new Error("pool gone");
    });
    signedIn(await login(FIREFOX_LINUX));
    expect(deps.noteDevice).toHaveBeenCalledTimes(1);
  });

  it("still closes the session cookie the browser had, after the note", async () => {
    const previous = "p".repeat(43);
    const started = await startLogin(new Request(`${APP}/api/v1/auth/login`), deps);
    const attempt = setCookie(started, LOGIN_COOKIE_NAME)!;
    const response = await finishLogin(
      new Request(
        idp.approve(new URL(started.headers.get("location")!), `${APP}/api/v1/auth/callback`),
        {
          headers: {
            cookie: `${LOGIN_COOKIE_NAME}=${cookieValue(attempt)}; ${SESSION_COOKIE_NAME}=${previous}`,
            "user-agent": FIREFOX_LINUX,
          },
        },
      ),
      deps,
    );
    signedIn(response);
    expect(deps.closeSession).toHaveBeenCalledWith(previous);
    expect(deps.noteDevice.mock.calls[0]![0]).not.toBe(previous);
  });

  it("notes nothing when the session does not open", async () => {
    deps.openSession.mockResolvedValue({ ok: false, reason: "refused" });
    const response = await login(FIREFOX_LINUX);
    expect(response.status).toBe(303);
    expect(setCookie(response, SESSION_COOKIE_NAME)).toBeUndefined();
    expect(deps.noteDevice).not.toHaveBeenCalled();
  });

  it("without the dependency the login is as before", async () => {
    const note = deps.noteDevice;
    delete (deps as AuthDeps).noteDevice;
    signedIn(await login(FIREFOX_LINUX));
    expect(note).not.toHaveBeenCalled();
  });
});
