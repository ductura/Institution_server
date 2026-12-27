import { afterEach, expect, it, vi } from "vitest";

import type {
  SimilarityExclusionRecord,
  SimilarityExclusions,
  SimilaritySettingsStore,
  SimilarityWork,
} from "../../database/index.ts";
import { SIMILARITY_ANSWER, SIMILARITY_SOURCE_ID } from "../../../test-support/similarity/index.ts";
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
const exclusions = {
  list: vi.fn<SimilarityExclusions["list"]>(),
  exclude: vi.fn<SimilarityExclusions["exclude"]>(),
  restore: vi.fn<SimilarityExclusions["restore"]>(),
};
const settings = {
  read: vi.fn<SimilaritySettingsStore["read"]>(),
  set: vi.fn<SimilaritySettingsStore["set"]>(),
  ofWork: vi.fn<SimilaritySettingsStore["ofWork"]>(),
};
const COUNTING = {
  categories: ["uncited" as const],
  minWords: 15 as const,
  minSource: 1 as const,
  without: "web" as const,
};
const SETTINGS = { ...COUNTING, setAt: "2026-12-27T08:00:00.000Z" };
const EXCLUSION: SimilarityExclusionRecord = {
  exclusionId: "7b6a5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c51",
  source: { id: SIMILARITY_SOURCE_ID, title: "Vijest", url: "https://vijesti.example/otok" },
  reason: "assignment_template",
  text: "Predložak zadatka.",
  excludedBy: { name: "Vesna Izmišljena", role: "teacher" },
  excludedAt: "2026-12-26T11:00:00.000Z",
  restoration: null,
};
let server: Running | undefined;
afterEach(async () => {
  vi.resetAllMocks();
  exclusions.list.mockResolvedValue({ status: "ok", exclusions: [] });
  settings.ofWork.mockResolvedValue({ status: "ok", settings: null });
  await server?.close();
  server = undefined;
});

exclusions.list.mockResolvedValue({ status: "ok", exclusions: [] });
settings.ofWork.mockResolvedValue({ status: "ok", settings: null });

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
      exclusions,
      settings,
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
    settings: null,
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
    exclusions: [],
    share: { percent: 87.5, matchedWords: 7 },
  });
});

it("counts the share again without an excluded source and leaves the report as it was", async () => {
  client.read.mockResolvedValue(similarityAnswerOf(SIMILARITY_ANSWER));
  const ask = await open();
  exclusions.list.mockResolvedValueOnce({ status: "ok", exclusions: [EXCLUSION] });
  expect(await (await ask()).json()).toMatchObject({
    report: { percent: 87.5, matchedWords: 7, sources: [{ id: SIMILARITY_SOURCE_ID }] },
    exclusions: [EXCLUSION],
    share: { percent: 0, matchedWords: 0 },
  });
  const { excludedAt: restoredAt, excludedBy: restoredBy } = EXCLUSION;
  const restored = { ...EXCLUSION, restoration: { text: "Ipak nije.", restoredAt, restoredBy } };
  exclusions.list.mockResolvedValueOnce({ status: "ok", exclusions: [restored] });
  expect(await (await ask()).json()).toMatchObject({
    exclusions: [restored],
    share: { percent: 87.5, matchedWords: 7 },
  });
});

const post = (body: unknown): RequestInit => ({
  method: "POST",
  headers: { ...HEADERS, "content-type": "application/json" },
  body: JSON.stringify(body),
});
const EXCLUDE = { sourceId: SIMILARITY_SOURCE_ID, reason: "assignment_template", text: "Zadano." };

const ASSIGNMENT = "00000000-0000-4000-8000-0000000f1a01";
/** The settings of an assignment, beside the works. */
const ofAssignment = (id = ASSIGNMENT, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${server!.port}/api/v1/teacher/assignments/${id}/similarity-settings`, {
    headers: HEADERS,
    ...init,
  });
const put = (body: unknown) => ({ ...post(body), method: "PUT" });

it("gives the settings of the assignment before the first check and leaves the share as it was", async () => {
  settings.ofWork.mockResolvedValue({ status: "ok", settings: SETTINGS });
  const ask = await open();
  client.read.mockResolvedValueOnce({ state: "none" });
  expect(await (await ask()).json()).toMatchObject({ state: "none", settings: SETTINGS });
  client.read.mockResolvedValueOnce(similarityAnswerOf(SIMILARITY_ANSWER));
  expect(await (await ask()).json()).toMatchObject({
    settings: SETTINGS,
    share: { percent: 87.5, matchedWords: 7 },
  });
});

it("reads, sets and removes the settings of an assignment", async () => {
  await open();
  settings.read.mockResolvedValue({ status: "ok", settings: null });
  expect(await (await ofAssignment()).json()).toEqual({ enabled: true, settings: null });
  settings.set.mockResolvedValueOnce({ status: "ok", settings: SETTINGS });
  const saved = await ofAssignment(ASSIGNMENT, put({ own: true, ...COUNTING }));
  expect([saved.status, await saved.json()]).toEqual([200, { enabled: true, settings: SETTINGS }]);
  settings.set.mockResolvedValueOnce({ status: "ok", settings: null });
  expect((await ofAssignment(ASSIGNMENT, put({ own: false, ...COUNTING }))).status).toBe(200);
  expect(settings.set.mock.calls.map((call) => call.slice(1))).toEqual([
    [ASSIGNMENT, { own: true, ...COUNTING }],
    [ASSIGNMENT, { own: false, ...COUNTING }],
  ]);
});

it("sets nothing for a stranger, a body of another shape or while the check is off", async () => {
  await open();
  settings.read.mockResolvedValue({ status: "not_found" });
  expect((await ofAssignment()).status).toBe(404);
  expect((await ofAssignment(ASSIGNMENT, put({ own: true, ...COUNTING }))).status).toBe(404);
  expect((await ofAssignment("nije-id")).status).toBe(404);
  expect((await ofAssignment(ASSIGNMENT, { headers: {} })).status).toBe(401);
  for (const change of [
    { categories: [] },
    { categories: ["uncited", "uncited"] },
    { categories: ["nepoznato"] },
    { minWords: 9 },
    { minSource: 3 },
    { without: "sve" },
    { own: null },
    { setAt: SETTINGS.setAt },
  ]) {
    const body = put({ own: true, ...COUNTING, ...change });
    expect((await ofAssignment(ASSIGNMENT, body)).status).toBe(422);
  }
  expect((await ofAssignment(ASSIGNMENT, put({}))).status).toBe(422);
  await server?.close();
  await open({ client: null });
  // A stranger reads the same 404 whether the check is on or off.
  expect((await ofAssignment(ASSIGNMENT, put({ own: false, ...COUNTING }))).status).toBe(404);
  settings.read.mockResolvedValue({ status: "ok", settings: SETTINGS });
  expect(await (await ofAssignment()).json()).toEqual({ enabled: false, settings: null });
  expect((await ofAssignment(ASSIGNMENT, put({ own: true, ...COUNTING }))).status).toBe(503);
  expect(settings.set).not.toHaveBeenCalled();
});

it("excludes a source under the title and the address of the report", async () => {
  client.read.mockResolvedValue(similarityAnswerOf(SIMILARITY_ANSWER));
  exclusions.exclude.mockResolvedValueOnce({ status: "ok", exclusion: EXCLUSION });
  const ask = await open();
  const answer = await ask("/exclusions", post(EXCLUDE));
  expect([answer.status, await answer.json()]).toEqual([201, EXCLUSION]);
  expect(exclusions.exclude.mock.calls[0]!.slice(1)).toEqual([
    "izmisljeni-rad-0001",
    { source: EXCLUSION.source, reason: "assignment_template", text: "Zadano." },
  ]);
  for (const [status, expected] of [
    ["conflict", 409],
    ["not_found", 404],
    ["invalid", 422],
  ] as const) {
    exclusions.exclude.mockResolvedValueOnce({ status });
    expect((await ask("/exclusions", post(EXCLUDE))).status).toBe(expected);
  }
});

it("writes nothing for the student, a source of no report, a body of another shape or no check", async () => {
  client.read.mockResolvedValue(similarityAnswerOf(SIMILARITY_ANSWER));
  const teacher = await open();
  expect((await teacher("/exclusions", post({ ...EXCLUDE, sourceId: SOURCE }))).status).toBe(404);
  for (const change of [
    { text: " " },
    { text: "a\u202Eb" },
    { reason: "plagiarism" },
    { title: "Moj naslov" },
  ]) {
    expect((await teacher("/exclusions", post({ ...EXCLUDE, ...change }))).status).toBe(422);
  }
  client.read.mockResolvedValueOnce({ state: "running" });
  expect((await teacher("/exclusions", post(EXCLUDE))).status).toBe(404);
  const restore = `/exclusions/${EXCLUSION.exclusionId}/restore`;
  for (const [change, status] of [
    [{ work: async () => ({ ...WORK, relation: "owner" }) as SimilarityWork }, 404],
    [{ work: async () => ({ status: "not_submitted" }) as const }, 404],
    [{ client: null }, 503],
  ] as const) {
    await server?.close();
    const ask = await open(change);
    expect((await ask("/exclusions", post(EXCLUDE))).status).toBe(status);
    expect((await ask(restore, post({ text: "Vraćam." }))).status).toBe(status);
  }
  expect(exclusions.exclude).not.toHaveBeenCalled();
  expect(exclusions.restore).not.toHaveBeenCalled();
});

it("takes an exclusion back with a reason, without asking the service", async () => {
  exclusions.restore.mockResolvedValueOnce({ status: "ok", exclusion: EXCLUSION });
  const ask = await open();
  const path = `/exclusions/${EXCLUSION.exclusionId}/restore`;
  expect((await ask(path, post({ text: "Ipak nije." }))).status).toBe(200);
  expect(exclusions.restore.mock.calls[0]!.slice(1)).toEqual([
    "izmisljeni-rad-0001",
    EXCLUSION.exclusionId,
    "Ipak nije.",
  ]);
  exclusions.restore.mockResolvedValueOnce({ status: "conflict" });
  expect((await ask(path, post({ text: "Opet." }))).status).toBe(409);
  expect((await ask("/exclusions/nije-id/restore", post({ text: "Vraćam." }))).status).toBe(422);
  expect((await ask(path, post({ text: "" }))).status).toBe(422);
  expect(client.read).not.toHaveBeenCalled();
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
