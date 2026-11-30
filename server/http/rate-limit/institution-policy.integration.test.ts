// SRV-NAT-POLITIKA through the server: the client IP comes from the clientIp
// layer (a trusted proxy on loopback and X-Forwarded-For), never from a header
// read by the policy. Addresses are from RFC 5737; sessions are invented.
import { afterEach, expect, it, vi } from "vitest";

import { ROUTES } from "../../contracts/index.ts";
import { SESSION_COOKIE_NAME } from "../../session/index.ts";
import {
  createDatabases,
  createLayers,
  parseTrustedProxies,
  type Route,
  startServer,
} from "../index.ts";
import {
  createAccountRateLimiter,
  createEgressRateLimiter,
  EGRESS_POLICY_VARIABLE,
  readRateLimitConfig,
} from "./index.ts";

const INSIDE = "198.51.100.23";
const OUTSIDE = "192.0.2.77";
const STUDENT = "a".repeat(43);
const OTHER_STUDENT = "b".repeat(43);
const NO_SESSION = "d".repeat(43);
const STATUS = "/api/v1/student/assignments/demo-a/submission";
const DEFAULT_PER_IP = "DUCTURA_RATE_LIMIT_DEFAULT_PER_IP";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

async function start() {
  // A small base default per IP shows which requests still take it.
  const config = readRateLimitConfig({
    [DEFAULT_PER_IP]: "4",
    [EGRESS_POLICY_VARIABLE]: "198.51.100.0/24=300",
  });
  expect(config.problems).toEqual([]);
  let time = 0;
  const now = () => time;
  const egress = createEgressRateLimiter(config.limits, config.egress, now);
  const handle = vi.fn<Route["handle"]>(async (_request, response) => {
    response.writeHead(200).end();
  });
  const routes = ROUTES.filter(({ id }) =>
    ["student.submission.get", "platform.health.get"].includes(id),
  ).map((contract) => ({ contract, handle }));
  const trusted = parseTrustedProxies("127.0.0.1");
  if (trusted === null) throw new Error("loopback must parse");
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({
      expectedOrigin: null,
      trustedProxies: trusted,
      rateLimiter: egress.limiter,
    }),
    routes: createAccountRateLimiter(
      config.limits,
      {
        currentActor: async (token: string) =>
          token === NO_SESSION
            ? { userId: null, institutionId: null }
            : {
                userId: token === OTHER_STUDENT ? "demo-b" : "demo-a",
                institutionId: "demo-faculty",
              },
        currentActorWithInstitution: async () => ({
          userId: null,
          institutionId: null,
          institutionSlug: null,
        }),
      },
      now,
      egress,
    )(routes),
  });
  close = running.close;
  const get = (path: string, from: string, token?: string) =>
    fetch(`http://127.0.0.1:${running.port}${path}`, {
      headers: {
        "x-forwarded-for": from,
        ...(token === undefined ? {} : { cookie: `${SESSION_COOKIE_NAME}=${token}` }),
      },
    });
  return { get, handle, advance: (ms: number) => (time += ms) };
}

it("caps own submission reads at 12 a minute per account from the range, with Retry-After", async () => {
  const { get, advance } = await start();
  for (let i = 0; i < 12; i += 1) expect((await get(STATUS, INSIDE, STUDENT)).status).toBe(200);
  const refused = await get(STATUS, INSIDE, STUDENT);
  expect(refused.status).toBe(429);
  expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
  // Another account behind the same egress keeps its own cap.
  expect((await get(STATUS, INSIDE, OTHER_STUDENT)).status).toBe(200);
  advance(60_000);
  expect((await get(STATUS, INSIDE, STUDENT)).status).toBe(200);
});

it("lets a confirmed session past the base limit of the address", async () => {
  const { get } = await start();
  // Base default per IP is 4; the two accounts make 8 requests from one egress.
  for (const token of [STUDENT, OTHER_STUDENT]) {
    for (let i = 0; i < 4; i += 1) expect((await get(STATUS, INSIDE, token)).status).toBe(200);
  }
});

it("keeps a cookie without a session on the base limit, with Retry-After", async () => {
  const { get, handle } = await start();
  for (let i = 0; i < 4; i += 1) expect((await get(STATUS, INSIDE, NO_SESSION)).status).toBe(200);
  const refused = await get(STATUS, INSIDE, NO_SESSION);
  expect(refused.status).toBe(429);
  expect(refused.headers.get("Retry-After")).not.toBeNull();
  expect(handle).toHaveBeenCalledTimes(4);
});

it("keeps a public route with a cookie on the base limit", async () => {
  const { get } = await start();
  for (let i = 0; i < 4; i += 1)
    expect((await get("/api/v1/health", INSIDE, STUDENT)).status).toBe(200);
  expect((await get("/api/v1/health", INSIDE, STUDENT)).status).toBe(429);
});

it("leaves an address outside the range on the base limit", async () => {
  const { get } = await start();
  for (let i = 0; i < 4; i += 1) expect((await get(STATUS, OUTSIDE, STUDENT)).status).toBe(200);
  const refused = await get(STATUS, OUTSIDE, STUDENT);
  expect(refused.status).toBe(429);
  expect(refused.headers.get("Retry-After")).not.toBeNull();
});
