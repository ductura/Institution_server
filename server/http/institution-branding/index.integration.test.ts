// institution.branding.get, institution.branding-logo.get and
// institution.branding.put (SRV-USTANOVA-ZNAK) on a real server with the real
// pipeline, over a fake store: the vectors, the headers of the logo, that a
// refused body never reaches the write, that who may write is asked before the
// logo is read (sigurnosni-nalazi#44), the one log record of an accepted
// write and 503 for a throw. Who may and which institution are the
// database's (db/main/tests/313-institution-branding.sql and
// institution-branding.pg.integration.test.ts). All values are invented.
import { readFileSync } from "node:fs";
import { crc32, deflateSync } from "node:zlib";

import { afterEach, describe, expect, it } from "vitest";

import { ROUTES } from "../../contracts/index.ts";
import type { InstitutionBrandingStore, StoredBranding } from "../../database/index.ts";
import { checkEvent } from "../../log/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createInstitutionBrandingRoutes } from "./index.ts";

type Vector = {
  name: string;
  request: {
    headers?: Record<string, string>;
    params?: Record<string, string>;
    query?: Record<string, string>;
    body?: Record<string, unknown>;
    rawBody?: string;
  };
  response: { status: number; headers?: Record<string, string>; body: unknown };
};
const load = (id: string) =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const GET = load("institution.branding.get");
const LOGO = load("institution.branding-logo.get");
const PUT = load("institution.branding.put");
const ORIGIN = "https://ductura.example.invalid";
const vector = (list: Vector[], name: string) => list.find((v) => v.name === name)!;
/** One PNG chunk: length, type, data and the CRC of type and data. */
const pngChunk = (type: string, data: Buffer) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typed = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typed));
  return Buffer.concat([length, typed, crc]);
};

const FULL = vector(GET, "with-logo").response.body as {
  logo: { sha256: string; bytes: number; width: number; height: number };
  [key: string]: unknown;
};
const PNG = Buffer.from(vector(LOGO, "png").response.body as string, "base64");
const STORED: StoredBranding = {
  shortLabel: "DEMO",
  universityNameHr: "Izmišljeno sveučilište",
  universityNameEn: "Invented University",
  logo: {
    mediaType: "image/png",
    width: 1,
    height: 1,
    sha256: FULL.logo.sha256,
    bytes: PNG.length,
  },
  sourceUrl: "https://primjer.invalid/znak.png",
  permissionNote: "Izmišljena napomena o dopuštenju.",
  updatedAt: "2026-12-03T09:30:00.000Z",
};

let running: Running | undefined;
const calls: unknown[][] = [];
const records: unknown[] = [];
let read: () => Promise<unknown> = async () => ({ status: "ok", branding: STORED });
let logo: () => Promise<unknown> = async () => ({
  status: "ok",
  mediaType: "image/png",
  bytes: PNG,
});
let put: () => Promise<unknown> = async () => ({ status: "ok", branding: STORED });
let writer: () => Promise<unknown> = async () => ({ status: "ok" });

async function start(): Promise<string> {
  const store = {
    read: (...args: unknown[]) => (calls.push(["read", ...args]), read()),
    logo: (...args: unknown[]) => (calls.push(["logo", ...args]), logo()),
    put: (...args: unknown[]) => (calls.push(["put", ...args]), put()),
    writer: (...args: unknown[]) => (calls.push(["writer", ...args]), writer()),
  } as unknown as InstitutionBrandingStore;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createInstitutionBrandingRoutes({
      store,
      log: async (record) => (records.push(record), { ok: true }) as never,
      now: () => new Date("2026-12-03T10:00:00.000Z"),
    }),
  });
  return `http://127.0.0.1:${running.port}/api/v1/institution/branding`;
}

afterEach(async () => {
  calls.length = 0;
  records.length = 0;
  read = async () => ({ status: "ok", branding: STORED });
  logo = async () => ({ status: "ok", mediaType: "image/png", bytes: PNG });
  put = async () => ({ status: "ok", branding: STORED });
  writer = async () => ({ status: "ok" });
  await running?.close();
  running = undefined;
});

const putOf = (base: string, v: Vector, body?: unknown) =>
  fetch(base, {
    method: "PUT",
    headers: v.request.headers ?? {},
    body:
      body === undefined
        ? (v.request.rawBody ?? JSON.stringify(v.request.body))
        : JSON.stringify(body),
  });

async function expectProblem(got: Response, v: Vector) {
  expect(got.status).toBe(v.response.status);
  expect(await got.json()).toEqual({
    ...(v.response.body as object),
    requestId: got.headers.get("x-request-id"),
  });
}

describe("institution.branding.get", () => {
  it("gives the stored mark with the address of its logo", async () => {
    const base = await start();
    const v = vector(GET, "with-logo");
    const got = await fetch(base, { headers: v.request.headers ?? {} });
    expect(got.status).toBe(200);
    expect(got.headers.get("cache-control")).toBe("no-store");
    expect(await got.json()).toEqual(v.response.body);
  });

  it("gives every field null without a mark, so WEB shows the neutral mark", async () => {
    read = async () => ({ status: "ok", branding: null });
    const base = await start();
    const v = vector(GET, "no-branding");
    const got = await fetch(base, { headers: v.request.headers ?? {} });
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(v.response.body);
  });

  it("answers 401 without a cookie and for an ended session, 422 for a query", async () => {
    const base = await start();
    await expectProblem(await fetch(base), vector(GET, "unauthorized"));
    expect(calls).toEqual([]);
    const q = vector(GET, "query-refused");
    await expectProblem(
      await fetch(`${base}?institutionId=${q.request.query!.institutionId}`, {
        headers: q.request.headers ?? {},
      }),
      q,
    );
    expect(calls).toEqual([]);
    read = async () => ({ status: "unauthorized" });
    const s = vector(GET, "with-logo");
    expect((await fetch(base, { headers: s.request.headers ?? {} })).status).toBe(401);
  });

  it("answers 503 when the store throws or answers outside the contract", async () => {
    read = async () => {
      throw new Error("down");
    };
    const base = await start();
    const v = vector(GET, "unavailable");
    await expectProblem(await fetch(base, { headers: v.request.headers ?? {} }), v);
    read = async () => ({ status: "ok", branding: { ...STORED, shortLabel: "PREDUGO" } });
    expect((await fetch(base, { headers: v.request.headers ?? {} })).status).toBe(503);
  });
});

describe("institution.branding-logo.get", () => {
  it("serves the bytes with their type, nosniff, the ETag and an immutable cache", async () => {
    const base = await start();
    const v = vector(LOGO, "png");
    const got = await fetch(`${base}/logo/${v.request.params!.hash}`, {
      headers: v.request.headers ?? {},
    });
    expect(got.status).toBe(200);
    expect(got.headers.get("content-type")).toBe("image/png");
    expect(got.headers.get("x-content-type-options")).toBe("nosniff");
    expect(got.headers.get("etag")).toBe(`"${v.request.params!.hash}"`);
    expect(got.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(Buffer.from(await got.arrayBuffer()).equals(PNG)).toBe(true);
    expect(calls).toEqual([["logo", expect.any(String), v.request.params!.hash]]);
  });

  it("answers 404 for an old hash, and a malformed one reaches the store as no hash", async () => {
    logo = async () => ({ status: "not_found" });
    const base = await start();
    const old = vector(LOGO, "old-hash");
    await expectProblem(
      await fetch(`${base}/logo/${old.request.params!.hash}`, {
        headers: old.request.headers ?? {},
      }),
      old,
    );
    const bad = vector(LOGO, "malformed-hash");
    await expectProblem(
      await fetch(`${base}/logo/${bad.request.params!.hash}`, {
        headers: bad.request.headers ?? {},
      }),
      bad,
    );
    expect(calls.at(-1)).toEqual(["logo", expect.any(String), ""]);
  });

  it("answers 401 without a cookie and 503 when the store throws", async () => {
    const base = await start();
    const v = vector(LOGO, "unauthorized");
    await expectProblem(await fetch(`${base}/logo/${v.request.params!.hash}`), v);
    logo = async () => {
      throw new Error("down");
    };
    const u = vector(LOGO, "unavailable");
    await expectProblem(
      await fetch(`${base}/logo/${u.request.params!.hash}`, { headers: u.request.headers ?? {} }),
      u,
    );
  });
});

describe("institution.branding.put", () => {
  it("stores the mark, answers it and hands one record to the log", async () => {
    const base = await start();
    const v = vector(PUT, "with-logo");
    const got = await putOf(base, v);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(v.response.body);
    expect(calls.map(([name]) => name)).toEqual(["writer", "put"]);
    const [, , write] = calls[1] as [string, string, { logo: { bytes: Buffer; width: number } }];
    expect(write.logo.bytes.equals(PNG)).toBe(true);
    expect(write.logo.width).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(records).toEqual([
      {
        time: "2026-12-03T10:00:00.000Z",
        event: "institution.branding_updated",
        requestId: expect.stringMatching(
          /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
        ),
        accountKind: "institution_admin",
        fields: { hasLogo: true },
      },
    ]);
    // The record passes the closed catalog the log service checks again.
    expect(checkEvent(records[0], { routes: new Set(ROUTES.map((r) => r.path)) }).ok).toBe(true);
  });

  it("stores a mark without a logo", async () => {
    put = async () => ({ status: "ok", branding: { ...STORED, logo: null } });
    const base = await start();
    const v = vector(PUT, "without-logo");
    const got = await putOf(base, v);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(v.response.body);
    expect((calls[1] as [string, string, { logo: unknown }])[2].logo).toBeNull();
  });

  it.each([
    "svg-refused",
    "signature-mismatch",
    "corrupt-image-data",
    "label-too-long",
    "type-without-bytes",
    "unknown-key",
  ])("refuses %s with 422 before the write", async (name) => {
    const base = await start();
    const v = vector(PUT, name);
    await expectProblem(await putOf(base, v), v);
    // At most the question whether the session may write; never the write.
    expect(calls.map(([call]) => call).filter((call) => call !== "writer")).toEqual([]);
    expect(records).toEqual([]);
  });

  it("asks who may write before it reads the logo", async () => {
    const base = await start();
    const v = vector(PUT, "corrupt-image-data");
    writer = async () => ({ status: "unauthorized" });
    const unauthorized = await putOf(base, v);
    expect(unauthorized.status).toBe(401);
    writer = async () => ({ status: "forbidden" });
    const forbidden = await putOf(base, v);
    expect(forbidden.status).toBe(403);
    expect(calls.map(([call]) => call)).toEqual(["writer", "writer"]);
    expect(records).toEqual([]);
  });

  /** Invented, blank: 4096 by 4096 RGBA at 16 bits, 134 MB of scanlines in about 130 KB. */
  const worstPng = () => {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(4096, 0);
    ihdr.writeUInt32BE(4096, 4);
    ihdr.set([16, 6, 0, 0, 0], 8);
    return Buffer.concat([
      Buffer.from("89504e470d0a1a0a", "hex"),
      pngChunk("IHDR", ihdr),
      pngChunk("IDAT", deflateSync(Buffer.alloc(4096 * (1 + 4096 * 8)))),
      pngChunk("IEND", Buffer.alloc(0)),
    ]);
  };

  it("answers 401 before it reads a large image for a session that may not write", async () => {
    const v = vector(PUT, "with-logo");
    const body = { ...(v.request.body as object), logoBase64: worstPng().toString("base64") };
    writer = async () => ({ status: "unauthorized" });
    const base = await start();
    const started = performance.now();
    const got = await putOf(base, v, body);
    expect(got.status).toBe(401);
    expect(performance.now() - started).toBeLessThan(200);
    expect(calls.map(([call]) => call)).toEqual(["writer"]);
  });

  it("refuses with 422 before the write a PNG whose image data inflates past the limit", async () => {
    const base = await start();
    const v = vector(PUT, "corrupt-image-data");
    const body = { ...(v.request.body as object), logoBase64: worstPng().toString("base64") };
    await expectProblem(await putOf(base, v, body), v);
    expect(calls.map(([call]) => call)).toEqual(["writer"]);
    expect(records).toEqual([]);
  });

  it("answers a teacher or a student 403 and writes no record", async () => {
    put = async () => ({ status: "forbidden" });
    const base = await start();
    const v = vector(PUT, "forbidden");
    await expectProblem(await putOf(base, v), v);
    expect(records).toEqual([]);
  });

  it("answers what the database refuses 422, an ended session 401 and a throw 503", async () => {
    const base = await start();
    const v = vector(PUT, "with-logo");
    put = async () => ({ status: "invalid_input" });
    expect((await putOf(base, v)).status).toBe(422);
    put = async () => ({ status: "unauthorized" });
    expect((await putOf(base, v)).status).toBe(401);
    put = async () => {
      throw new Error("down");
    };
    await expectProblem(await putOf(base, vector(PUT, "unavailable")), vector(PUT, "unavailable"));
    expect(records).toEqual([]);
  });

  it.each([
    "unsupported-media-type",
    "invalid-json",
    "origin-missing",
    "cross-site",
    "unauthorized",
  ])("vector %s never reaches the store", async (name) => {
    const base = await start();
    const v = vector(PUT, name);
    const got = await putOf(base, v);
    expect(got.status).toBe(v.response.status);
    expect(calls).toEqual([]);
  });
});
