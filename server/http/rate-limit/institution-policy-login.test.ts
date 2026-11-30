// SRV-NAT-POLITIKA: the mounted login route issues the return pass, so a
// callback from the egress range finishes in the wider quota. Invented values
// only; the provider is a stub on a .invalid host and is never called.
import type { IncomingMessage, ServerResponse } from "node:http";

import { expect, it } from "vitest";

import { clientIpLayer, DEFAULT_RATE_LIMITS, NO_TRUSTED_PROXIES } from "../../traffic/index.ts";
import { type AuthDeps, createAuthRoutes } from "../index.ts";
import { createEgressRateLimiter, parseEgressPolicy, readRateLimitConfig } from "./index.ts";

const INSIDE = "198.51.100.23";

async function request(url: string): Promise<IncomingMessage> {
  const message = {
    method: "GET",
    url,
    headers: {},
    socket: { remoteAddress: INSIDE },
  } as unknown as IncomingMessage;
  await clientIpLayer(NO_TRUSTED_PROXIES)(message);
  return message;
}

function fakeResponse() {
  let setCookies: string[] = [];
  const response = {
    writeHead(_status: number, headers: Record<string, string | string[]> = {}) {
      const value = headers["set-cookie"];
      setCookies = value === undefined ? [] : [value].flat();
      return response;
    },
    end: () => response,
  };
  return { response: response as unknown as ServerResponse, setCookies: () => setCookies };
}

it("a login start through the route gives its callback the wider quota", async () => {
  const deps = {
    config: { redirectUri: new URL("https://ductura.invalid/api/v1/auth/callback") },
    oidc: { authorizationUrl: async () => new URL("https://idp.invalid/authorize") },
  } as unknown as AuthDeps;
  const login = createAuthRoutes({}, () => deps).find(
    (route) => route.contract.id === "auth.login.get",
  );
  if (login === undefined) throw new Error("login route must exist");
  const policy = parseEgressPolicy("198.51.100.0/24=300");
  if (policy === null) throw new Error("policy must parse");
  const egress = createEgressRateLimiter(readRateLimitConfig({}).limits, policy, () => 5_000);

  const callbacks: IncomingMessage[] = [];
  const count = DEFAULT_RATE_LIMITS.login.perIp + 10;
  for (let i = 0; i < count; i += 1) {
    const start = await request("/api/v1/auth/login");
    expect(egress.limiter.check(start).allowed).toBe(true);
    const { response, setCookies } = fakeResponse();
    await login.handle(start, response, {});
    const attempt = setCookies()
      .map((line) => line.split(";", 1)[0] ?? "")
      .find((pair) => pair.startsWith("__Host-ductus_login="));
    if (attempt === undefined) throw new Error("the login route must set its attempt cookie");
    const state = JSON.parse(
      Buffer.from(attempt.slice(attempt.indexOf("=") + 1), "base64url").toString("utf8"),
    ).state as string;
    const back = await request(`/api/v1/auth/callback?code=c&state=${state}`);
    back.headers.cookie = attempt;
    callbacks.push(back);
  }
  // Without the pass from the route, the base 30 would refuse the rest.
  expect(callbacks.map((back) => egress.limiter.check(back).allowed)).toEqual(
    Array<boolean>(count).fill(true),
  );
});
