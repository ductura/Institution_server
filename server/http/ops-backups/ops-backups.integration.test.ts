import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  EMPTY_BACKUP_JOURNAL,
  createBackupService,
  type BackupStatusJournal,
} from "../../backup/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createOpsBackupsRoute, createOpsBackupsRouteFor } from "./index.ts";

// NF-O-KOPIJE-SRV: GET /api/v1/ops/backups behind the real step 8 of the
// pipeline. Every token and value is invented.
const PATH = "/api/v1/ops/backups";
const TOKEN = "izmisljeni-token-operatera-0000000000000001";
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const JOURNAL: BackupStatusJournal = {
  lastSuccess: {
    at: "2026-12-11T03:15:00.000Z",
    bytes: 52428800,
    durationMs: 184000,
    databases: 3,
  },
  offsite: { state: "verified", at: "2026-12-11T03:15:00.000Z" },
  lastFailure: { at: "2026-12-09T03:15:00.000Z", reason: "run_failed" },
  lastRestore: { at: "2026-12-01T04:00:00.000Z", ok: true, durationMs: 95000 },
};
const currentActor = vi.fn(async (token: string) =>
  token === TOKEN
    ? { userId: "0b9f6a2e-4c1d-4e8a-9f3b-5a6c7d8e9f01", institutionId: null }
    : { userId: null, institutionId: null },
);
const reader = { actorReader: { currentActor } };
const servers: Running[] = [];
let read: () => Promise<BackupStatusJournal | null> = async () => JOURNAL;
let open: Running;
let unconfirmed: Running;
let unconfigured: Running;

async function start(
  layers: Parameters<typeof createLayers>[0],
  route = createOpsBackupsRoute(reader, createBackupService({ read: () => read() })),
): Promise<Running> {
  const running = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers(layers),
    databases: createDatabases(),
    routes: [route],
  });
  servers.push(running);
  return running;
}

beforeAll(async () => {
  const expectedOrigin = "https://ductura.example.invalid";
  const operator = {
    expectedOrigin,
    operators: async () => "listed" as const,
    secondFactor: async () => "confirmed" as const,
  };
  open = await start(operator);
  unconfirmed = await start({ expectedOrigin, operators: async () => "listed" });
  // The route as the entry builds it: no journal file named, so none is kept.
  unconfigured = await start(operator, createOpsBackupsRouteFor(reader, {}));
});
afterAll(async () => {
  await Promise.all(servers.map(async (running) => running.close()));
});

const get = (path = PATH, headers: Record<string, string> = { cookie: COOKIE }, server = open) =>
  fetch(`http://127.0.0.1:${server.port}${path}`, { headers });

describe("ops.backups.get", () => {
  it("200: the last set, offsite, last failure and last restore proof", async () => {
    read = async () => JOURNAL;
    const response = await get();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(JOURNAL);
  });

  it("200 with nulls where nothing was recorded", async () => {
    read = async () => EMPTY_BACKUP_JOURNAL;
    expect(await (await get()).json()).toEqual(EMPTY_BACKUP_JOURNAL);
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

  it("404 where the server keeps no journal, and for a path that is not the route", async () => {
    expect((await get(PATH, { cookie: COOKIE }, unconfigured)).status).toBe(404);
    expect((await get(`${PATH}/x`)).status).toBe(404);
    read = async () => null;
    expect((await get()).status).toBe(404);
  });

  it("422 for any query, and nothing is read", async () => {
    const spy = vi.fn(async () => JOURNAL);
    read = spy;
    expect((await get(`${PATH}?x=1`)).status).toBe(422);
    expect(spy).not.toHaveBeenCalled();
  });

  it("503 when the journal cannot be read or does not fit the contract, with no detail", async () => {
    read = () => Promise.reject(new Error("/srv/kopije/status.json EACCES"));
    const failed = await get();
    expect(failed.status).toBe(503);
    expect(JSON.stringify(await failed.json())).not.toContain("/srv");
    read = async () => ({ ...JOURNAL, extra: "x" }) as unknown as BackupStatusJournal;
    expect((await get()).status).toBe(503);
  });

  it("every vector answers as recorded", async () => {
    const { vectors } = JSON.parse(
      readFileSync(
        new URL("../../contracts/vectors/ops.backups.get.json", import.meta.url),
        "utf8",
      ),
    ) as { vectors: { kind: string; response: { status: number } }[] };
    expect(vectors.map((v) => v.response.status).sort()).toEqual([
      200, 200, 401, 403, 404, 422, 503,
    ]);
  });
});
