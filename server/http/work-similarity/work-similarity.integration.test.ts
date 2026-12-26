import { afterEach, expect, it, vi } from "vitest";

import type { SimilarityWork } from "../../database/index.ts";
import { SIMILARITY_ANSWER } from "../../../test-support/similarity/index.ts";
import { similarityAnswerOf, type SimilarityClient } from "../../external/similarity/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { CSP_HEADER, SOURCE_COPY_POLICY } from "../security/index.ts";
import { SIMILARITY_SECRET_VARIABLE, SIMILARITY_URL_VARIABLE, similarityConfig } from "./config.ts";
import { createWorkSimilarityRoutes, type WorkSimilarityDeps } from "./index.ts";

// PODUDARNOST-SRV: who may ask, what leaves for the service and how somebody
// else's page is served. Fictional data.
const ORIGIN = "https://ductura.example.invalid";
const SOURCE = "1f43cecceb48b245";
const HEADERS = {
  cookie: `__Host-ductus_session=${"D".repeat(43)}`,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
};
const WORK: SimilarityWork = {
  status: "ok",
  workId: "stvarni-rad",
  relation: "teacher",
  submitted: true,
  revision: 3,
  body: "{}",
  savedAt: "2026-12-26T09:00:00.000Z",
};

const client = {
  read: vi.fn<SimilarityClient["read"]>(),
  start: vi.fn<SimilarityClient["start"]>(),
  source: vi.fn<SimilarityClient["source"]>(),
};
let server: Running | undefined;
afterEach(async () => {
  vi.resetAllMocks();
  await server?.close();
  server = undefined;
});

async function open(change: Partial<WorkSimilarityDeps> = {}) {
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createWorkSimilarityRoutes({
      client,
      asker: async () => ({ userId: "u", institutionId: "i", slug: "demo-fakultet" }),
      work: async () => WORK,
      docx: async () => Buffer.from("PK"),
      ...change,
    }),
  });
  const base = `http://127.0.0.1:${server.port}/api/v1/works/izmisljeni-rad-0001/similarity`;
  return (path = "", init: RequestInit = {}) => fetch(base + path, { headers: HEADERS, ...init });
}

it("answers off and sends nothing while the check is off or the faculty is a real one", async () => {
  const work = vi.fn<WorkSimilarityDeps["work"]>();
  for (const change of [
    { client: null },
    { asker: async () => ({ userId: "u", institutionId: "i", slug: "pravi-fakultet" }) },
  ]) {
    const ask = await open({ ...change, work });
    expect(await (await ask()).json()).toEqual({ state: "off" });
    expect((await ask("", { method: "POST" })).status).toBe(503);
    expect((await ask(`/sources/${SOURCE}`)).status).toBe(404);
    await server?.close();
    server = undefined;
  }
  expect(work).not.toHaveBeenCalled();
  expect(client.read).not.toHaveBeenCalled();
});

it("tells a teacher only that the work is not submitted", async () => {
  const ask = await open({ work: async () => ({ status: "not_submitted" }) });
  expect(await (await ask()).json()).toEqual({ state: "not_submitted" });
  expect((await ask("", { method: "POST" })).status).toBe(404);
  expect((await ask(`/sources/${SOURCE}`)).status).toBe(404);
  expect(client.read).not.toHaveBeenCalled();
});

it("refuses without a session and without the relation", async () => {
  const ask = await open({ work: async () => ({ status: "not_found" }) });
  expect((await ask("", { headers: {} })).status).toBe(401);
  expect((await ask()).status).toBe(404);
  expect((await ask("", { method: "POST", headers: { cookie: HEADERS.cookie } })).status).toBe(403);
});

it("names a submitted version by its revision and the text before by the work alone", async () => {
  client.read.mockResolvedValue({ state: "running" });
  const teacher = await open();
  expect(await (await teacher()).json()).toEqual({
    state: "running",
    revision: 3,
    submitted: true,
  });
  await server?.close();
  const owner = await open({
    work: async () => ({ ...WORK, relation: "owner", submitted: false }) as SimilarityWork,
  });
  await owner();
  expect(client.read.mock.calls.map(([subject]) => subject)).toMatchObject([
    { workId: "stvarni-rad#3", relation: "teacher", submitted: true },
    { workId: "stvarni-rad", relation: "owner", submitted: false },
  ]);
});

it("starts a check and passes on when to ask again", async () => {
  const ask = await open();
  client.start.mockResolvedValueOnce({ status: "started" });
  expect((await ask("", { method: "POST" })).status).toBe(202);
  client.start.mockResolvedValueOnce({ status: "too_soon", retryAfter: 240 });
  const soon = await ask("", { method: "POST" });
  expect([soon.status, soon.headers.get("retry-after")]).toEqual([429, "240"]);
});

it("gives the report of the service as the contract says", async () => {
  client.read.mockResolvedValue(similarityAnswerOf(SIMILARITY_ANSWER));
  const answer = await (await open())();
  expect(answer.status).toBe(200);
  expect(answer.headers.get("cache-control")).toBe("no-store");
  expect(await answer.json()).toMatchObject({
    state: "done",
    revision: 3,
    submitted: true,
    report: { percent: 87.5, matches: [{ category: "uncited" }] },
  });
});

it("answers 503 for a report that is not as agreed and for a service that is down", async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  const ask = await open();
  client.read.mockResolvedValueOnce({ state: "done", report: { percent: 7 } });
  expect((await ask()).status).toBe(503);
  client.read.mockRejectedValueOnce(new Error("similarity: stanje answered 500"));
  expect((await ask()).status).toBe(503);
});

it("serves a page of somebody else sandboxed, and only that answer", async () => {
  const ask = await open();
  client.source.mockResolvedValueOnce({ type: "text/html", bytes: Buffer.from("<mark>x</mark>") });
  const page = await ask(`/sources/${SOURCE}`);
  expect(await page.text()).toBe("<mark>x</mark>");
  expect(page.headers.get(CSP_HEADER)).toBe(SOURCE_COPY_POLICY);
  expect(SOURCE_COPY_POLICY).toMatch(/^sandbox /u);
  expect(SOURCE_COPY_POLICY).not.toMatch(/allow-scripts|allow-same-origin|allow-forms/u);
  expect(page.headers.get("x-content-type-options")).toBe("nosniff");

  client.source.mockResolvedValueOnce({ type: "application/pdf", bytes: Buffer.from("%PDF-") });
  const pdf = await ask(`/sources/${SOURCE}?part=pdf`);
  expect(pdf.headers.get("content-type")).toBe("application/pdf");
  expect(pdf.headers.get(CSP_HEADER)).not.toBe(SOURCE_COPY_POLICY);

  client.source.mockResolvedValueOnce(null);
  expect((await ask(`/sources/${SOURCE}`)).status).toBe(404);
  expect((await ask("/sources/nije-izvor")).status).toBe(404);
  expect((await ask(`/sources/${SOURCE}?part=slika`)).status).toBe(422);
  expect((await ask(`/sources/${SOURCE}?dio=pdf`)).status).toBe(422);
  expect(client.source).toHaveBeenCalledTimes(3);
});

it("is on only in local development with the fake identity", () => {
  const env = {
    NODE_ENV: "development",
    DUCTUS_AUTH_PROVIDER: "fake-oidc",
    [SIMILARITY_URL_VARIABLE]: "http://127.0.0.1:4180",
    [SIMILARITY_SECRET_VARIABLE]: "s".repeat(32),
  };
  expect(similarityConfig(env)).toEqual({
    origin: "http://127.0.0.1:4180",
    secret: "s".repeat(32),
  });
  for (const change of [
    { NODE_ENV: "production" },
    { DUCTUS_AUTH_PROVIDER: "srce" },
    { [SIMILARITY_URL_VARIABLE]: "https://servis.example.invalid" },
    { [SIMILARITY_SECRET_VARIABLE]: "kratka" },
    { [SIMILARITY_SECRET_VARIABLE]: undefined },
  ]) {
    expect(similarityConfig({ ...env, ...change })).toBeNull();
  }
});
