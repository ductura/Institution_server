// The chain Cloudflare -> Render -> application (POGON-CLOUDFLARE-PROXY-SRV;
// runbook docs/CLOUDFLARE.md) on a real node:http server. The socket peer is
// 127.0.0.1, standing in for Render's balancer (10.0.0.0/8 in production);
// X-Forwarded-For is what reaches the process: Cloudflare appends the address
// that connected to it, then the balancer appends the Cloudflare edge it got
// the request from. Clients are documentation addresses; the edge hops are
// from Cloudflare's own published ranges (cloudflare-ranges.ts).
import { createServer, request as httpRequest, type Server } from "node:http";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { clientIpLayer, clientIpOf, createRateLimiter, parseTrustedProxies } from "./index.ts";

const BALANCER = "127.0.0.1/32";
const WITH_CLOUDFLARE = `${BALANCER}, cloudflare`;
const CLIENT = "203.0.113.7";
const OTHER_CLIENT = "203.0.113.8";
const CLIENT_V6 = "2001:db8::7";
const EDGE = "172.70.1.2";
const EDGE_V6 = "2606:4700:10::1";
const LOGIN = "/api/v1/auth/login";

type Served = { server: Server; port: number };

/** A server that answers each request with the client IP and the rate-limit decision. */
async function serve(trusted: string): Promise<Served> {
  const list = parseTrustedProxies(trusted);
  if (list === null) throw new Error("bad test list");
  const layer = clientIpLayer(list);
  const limiter = createRateLimiter({
    limits: {
      login: { perIp: 2, perAccount: null },
      enroll: { perIp: 300, perAccount: 10 },
      save: { perIp: 1200, perAccount: 120 },
      default: { perIp: 3000, perAccount: 300 },
    },
    now: () => 0,
    sessionTokenOf: () => null,
  });
  const server = createServer(async (request, response) => {
    await layer(request);
    const decision = limiter.check(request);
    response.writeHead(decision.allowed ? 200 : 429, { "content-type": "application/json" });
    response.end(JSON.stringify({ ip: clientIpOf(request) }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  return { server, port: typeof address === "object" && address !== null ? address.port : 0 };
}

function get(
  { port }: Served,
  forwarded: string | undefined,
  path = "/api/v1/health",
): Promise<{ status: number; ip: string | null }> {
  return new Promise((resolve, reject) => {
    const headers = forwarded === undefined ? {} : { "x-forwarded-for": forwarded };
    const req = httpRequest({ host: "127.0.0.1", port, path, headers }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.on("end", () => {
        const parsed = JSON.parse(body) as { ip: string | null };
        resolve({ status: response.statusCode ?? 0, ip: parsed.ip });
      });
    });
    req.on("error", reject);
    req.end();
  });
}

const close = (served: Served) =>
  new Promise<void>((resolve) => served.server.close(() => resolve()));

describe("Cloudflare -> Render -> application", () => {
  let behindCloudflare: Served;
  let renderOnly: Served;

  beforeAll(async () => {
    behindCloudflare = await serve(WITH_CLOUDFLARE);
    renderOnly = await serve(BALANCER);
  });

  afterAll(async () => {
    await Promise.all([close(behindCloudflare), close(renderOnly)]);
  });

  it("finds the real client through Cloudflare and the balancer", async () => {
    expect((await get(behindCloudflare, `${CLIENT}, ${EDGE}`)).ip).toBe(CLIENT);
    expect((await get(behindCloudflare, `${CLIENT_V6}, ${EDGE_V6}`)).ip).toBe(CLIENT_V6);
    expect((await get(behindCloudflare, `${CLIENT}, ${EDGE_V6}`)).ip).toBe(CLIENT);
  });

  it("without the Cloudflare entry sees only the Cloudflare edge (what this task fixes)", async () => {
    expect((await get(renderOnly, `${CLIENT}, ${EDGE}`)).ip).toBe(EDGE);
  });

  it("ignores what the client wrote itself in X-Forwarded-For", async () => {
    const forged = `198.51.100.9, ${EDGE}, ${CLIENT}, ${EDGE}`;
    expect((await get(behindCloudflare, forged)).ip).toBe(CLIENT);
  });

  it("finds the real client when Cloudflare is bypassed and Render is reached directly", async () => {
    // Render appends the address that connected to it; the forged entry stays left of it.
    expect((await get(behindCloudflare, `198.51.100.9, ${CLIENT}`)).ip).toBe(CLIENT);
    expect((await get(behindCloudflare, `${EDGE}, ${CLIENT}`)).ip).toBe(CLIENT);
  });

  it("never reads the header when the peer is not a trusted balancer", async () => {
    const served = await serve("cloudflare");
    try {
      expect((await get(served, `${CLIENT}, ${EDGE}`)).ip).toBe("127.0.0.1");
    } finally {
      await close(served);
    }
  });

  it("counts the login limit per real client, not per Cloudflare edge", async () => {
    const served = await serve(WITH_CLOUDFLARE);
    try {
      const login = (client: string) => get(served, `${client}, ${EDGE}`, LOGIN);
      expect((await login(CLIENT)).status).toBe(200);
      expect((await login(CLIENT)).status).toBe(200);
      expect((await login(CLIENT)).status).toBe(429);
      // Another client behind the same edge still has its own bucket.
      expect((await login(OTHER_CLIENT)).status).toBe(200);
    } finally {
      await close(served);
    }
  });
});
