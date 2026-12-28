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
const ORIGIN = "http://ductura.invalid";
/** An invented session token per account number; its user id is `demo-<n>`. */
const account = (n: number) => `n${String(n).padStart(42, "0")}`;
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
    [
      "student.submission.get",
      "platform.health.get",
      "evidence.team-changes.post",
      "evidence.commit.post",
      "submission.submit.post",
      "submission.submit-second.post",
      "submission.submit-third.post",
      "submission.submit-fourth.post",
    ].includes(id),
  ).map((contract) => ({ contract, handle }));
  const trusted = parseTrustedProxies("127.0.0.1");
  if (trusted === null) throw new Error("loopback must parse");
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({
      expectedOrigin: ORIGIN,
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
                userId: token.startsWith("n")
                  ? `demo-${token}`
                  : token === OTHER_STUDENT
                    ? "demo-b"
                    : "demo-a",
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
  const post = (path: string, token: string) =>
    fetch(`http://127.0.0.1:${running.port}${path}`, {
      method: "POST",
      headers: {
        "x-forwarded-for": INSIDE,
        origin: ORIGIN,
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${token}`,
      },
      body: "{}",
    });
  return { get, post, handle, advance: (ms: number) => (time += ms) };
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

it("shares the six submission attempts of an account across v1 to v4", async () => {
  const { post } = await start();
  const paths = [
    "/api/v1/submission",
    "/api/v1/submission/v2",
    "/api/v1/submission/v3",
    "/api/v1/submission/v4",
  ];
  // ED-OGL-6-SRV: v4 takes from the same six: one on each major, then two more.
  for (const path of [...paths, paths[0]!, paths[3]!]) {
    expect((await post(path, STUDENT)).status).toBe(200);
  }
  for (const path of paths) {
    const refused = await post(path, STUDENT);
    expect(refused.status).toBe(429);
    expect(refused.headers.get("Retry-After")).not.toBeNull();
  }
});

it("a refusal by the shared profile bucket costs the account nothing", async () => {
  const { get, advance } = await start();
  // Profile 300 holds 300 status reads; 25 accounts take them, 12 each.
  for (let n = 0; n < 25; n += 1) {
    for (let i = 0; i < 12; i += 1)
      expect((await get(STATUS, INSIDE, account(n))).status).toBe(200);
  }
  const late = account(99);
  for (let i = 0; i < 6; i += 1) {
    const refused = await get(STATUS, INSIDE, late);
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
  }
  // A second refills 15 reads (900 a minute); the late account still has all 12 of its own.
  advance(1000);
  for (let i = 0; i < 12; i += 1) expect((await get(STATUS, INSIDE, late)).status).toBe(200);
});

it("caps the fetch of team changes per account over its sessions, apart from saves", async () => {
  const { get, post } = await start();
  const fetchPath = "/api/v1/evidence/team-changes";
  // Three sessions of one account; each alone may take 60 at once.
  const third = "e".repeat(43);
  for (const token of [STUDENT, "c".repeat(43)]) {
    for (let i = 0; i < 60; i += 1) expect((await post(fetchPath, token)).status).toBe(200);
  }
  const refused = await post(fetchPath, third);
  expect(refused.status).toBe(429);
  expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
  expect((await post("/api/v1/evidence/commit", third)).status).toBe(200);
  expect((await get(STATUS, INSIDE, third)).status).toBe(200);
  expect((await post(fetchPath, OTHER_STUDENT)).status).toBe(200);
});
