import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { API_VERSION, MIN_CLIENT_VERSION } from "../../contracts/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createOpsStatusRouteFor } from "./index.ts";

// NF-O-VERZIJA-SRV: GET /api/v1/ops/status behind the real step 8 of the
// pipeline. Every token and value is invented.
const PATH = "/api/v1/ops/status";
const TOKEN = "izmisljeni-token-operatera-0000000000000001";
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const RELEASE = {
  tag: "v0.1.0",
  commit: "0123456789abcdef0123456789abcdef01234567",
  builtAt: "2026-12-01T10:00:00.000Z",
};
const currentActor = vi.fn(async (token: string) =>
  token === TOKEN
    ? { userId: "0b9f6a2e-4c1d-4e8a-9f3b-5a6c7d8e9f01", institutionId: null }
    : { userId: null, institutionId: null },
);
const servers: Running[] = [];
let open: Running;
let unconfirmed: Running;
let bare: Running;

async function start(
  layers: Parameters<typeof createLayers>[0],
  release = RELEASE,
): Promise<Running> {
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers(layers),
    databases: createDatabases(),
    routes: [
      createOpsStatusRouteFor(
        { actorReader: { currentActor } },
        { serverVersion: "0.1.0", release },
      ),
    ],
  });
  servers.push(running);
  return running;
}

beforeAll(async () => {
  const expectedOrigin = "https://ductura.example.invalid";
  open = await start({
    expectedOrigin,
    operators: async () => "listed",
    secondFactor: async () => "confirmed",
  });
  unconfirmed = await start({ expectedOrigin, operators: async () => "listed" });
  bare = await start(
    { expectedOrigin, operators: async () => "listed", secondFactor: async () => "confirmed" },
    { tag: null, commit: null, builtAt: null } as unknown as typeof RELEASE,
  );
});
afterAll(async () => {
  await Promise.all(servers.map(async (running) => running.close()));
});

const get = (path = PATH, headers: Record<string, string> = { cookie: COOKIE }, server = open) =>
  fetch(`http://127.0.0.1:${server.port}${path}`, { headers });

describe("ops.status.get", () => {
  it("200: the versions and the release of the build", async () => {
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      apiVersion: API_VERSION,
      serverVersion: "0.1.0",
      minClientVersion: MIN_CLIENT_VERSION,
      release: RELEASE,
    });
  });

  it("200 with nulls when the build recorded no release", async () => {
    const body = (await (await get(PATH, { cookie: COOKIE }, bare)).json()) as {
      release: unknown;
    };
    expect(body.release).toEqual({ tag: null, commit: null, builtAt: null });
  });

  it("401 without a session, and for a session that is not live", async () => {
    expect((await get(PATH, {})).status).toBe(401);
    const old = "__Host-ductus_session=izmisljeni-token-zatvoren-000000000000000";
    expect((await get(PATH, { cookie: old })).status).toBe(401);
  });

  it("403 across sites, and without a confirmed second factor (step 8)", async () => {
    expect((await get(PATH, { cookie: COOKIE, "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await get(PATH, { cookie: COOKIE }, unconfirmed)).status).toBe(403);
  });

  it("404 for a path that is not the route", async () => {
    expect((await get(`${PATH}/x`)).status).toBe(404);
  });

  it("422 for any query", async () => {
    expect((await get(`${PATH}?x=1`)).status).toBe(422);
  });

  it("every vector answers as recorded", async () => {
    const { vectors } = JSON.parse(
      readFileSync(new URL("../../contracts/vectors/ops.status.get.json", import.meta.url), "utf8"),
    ) as { vectors: { kind: string; response: { status: number } }[] };
    expect(vectors.map((v) => v.response.status).sort()).toEqual([200, 200, 401, 403, 422]);
  });
});
