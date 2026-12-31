// The HTTP edge of the comparison with own earlier work (ED-NOV-05-SRV): who may,
// each answer of the database and of the comparison, the limits, and what the
// answer never holds. The real rights are own-reuse.pg.integration.test.ts.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { OWN_REUSE_PER_WINDOW } from "../../contracts/index.ts";
import type { ActorReader, OwnReuseReader } from "../../database/index.ts";
import type { OwnReuseAnswer } from "../../evidence/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import {
  createOwnReuseLimits,
  createOwnReuseRoute,
  OWN_REUSE_RUNNING_MAX,
  type OwnReuseRouteDeps,
} from "./index.ts";

const PATH = "/api/v1/student/works/novi-rad/own-reuse/raniji-rad";
const TOKEN = "A".repeat(43);
const record = (documentId: string) => ({
  institutionId: "00000000-0000-4000-8000-00000000a001",
  evidencePackageId: `pkg-${documentId}`,
  documentId,
  segmentHashes: [],
});
const FOUND = { status: "found", current: record("novi"), earlier: record("raniji") } as const;
const PLACE = {
  current: { block: 1, start: 0, end: 9, blockId: "odlomak-1" },
  earlier: { block: 4, start: 2, end: 11 },
  text: "isti opis",
};
const OK: OwnReuseAnswer = { status: "ok", places: [PLACE], more: false };

const currentActor = vi.fn<ActorReader["currentActor"]>();
const readSources = vi.fn<OwnReuseReader["readSources"]>();
const compare = vi.fn<OwnReuseRouteDeps["compare"]>();
const running: Running[] = [];

async function start(deps: Partial<OwnReuseRouteDeps> = {}): Promise<string> {
  const server = await startServer({
    host: "127.0.0.1",
    port: 0,
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    databases: createDatabases(),
    routes: [
      createOwnReuseRoute({
        actors: { currentActor } as unknown as ActorReader,
        works: { readSources },
        limits: createOwnReuseLimits(),
        compare,
        ...deps,
      }),
    ],
  });
  running.push(server);
  return `http://127.0.0.1:${server.port}`;
}
const get = (base: string, headers: Record<string, string> = {}, path = PATH) =>
  fetch(`${base}${path}`, {
    headers: { cookie: `__Host-ductus_session=${TOKEN}`, ...headers },
  });
const as = (letter: string) => ({ cookie: `__Host-ductus_session=${letter.repeat(43)}` });
async function outcome(answer: Promise<Response>): Promise<[number, string]> {
  const response = await answer;
  return [response.status, ((await response.json()) as { code: string }).code];
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  currentActor.mockImplementation(async (token) => ({
    userId: `osoba-${token[0]!}`,
    institutionId: "ustanova",
  }));
  readSources.mockResolvedValue(FOUND);
  compare.mockResolvedValue(OK);
});
afterEach(async () => {
  await Promise.all(running.splice(0).map((server) => server.close()));
  vi.restoreAllMocks();
});

it("answers the places and nothing else, uncached, for the two works of the path", async () => {
  const response = await get(await start(), { "sec-fetch-site": "same-origin" });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ places: [PLACE], more: false });
  expect(readSources).toHaveBeenCalledWith(TOKEN, "novi-rad", "raniji-rad");
  expect(compare).toHaveBeenCalledWith(FOUND.current, FOUND.earlier);
});

it("refuses another site, a missing session and a malformed work before the database", async () => {
  const base = await start();
  expect(await outcome(get(base, { "sec-fetch-site": "cross-site" }))).toEqual([403, "forbidden"]);
  expect(await outcome(get(base, { cookie: "" }))).toEqual([401, "unauthorized"]);
  currentActor.mockResolvedValueOnce({ userId: null, institutionId: null } as never);
  expect(await outcome(get(base))).toEqual([401, "unauthorized"]);
  currentActor.mockRejectedValue(new Error("baza"));
  expect(await outcome(get(base))).toEqual([503, "unavailable"]);
  currentActor.mockResolvedValue({ userId: "osoba", institutionId: "ustanova" });
  for (const path of [PATH.replaceAll("novi-rad", "%20"), PATH.replaceAll("raniji-rad", "a%00b")]) {
    expect(await outcome(get(base, {}, path))).toEqual([404, "not_found"]);
  }
  expect(readSources).not.toHaveBeenCalled();
});

it.each([
  ["not_found", 404, "not_found"],
  ["unauthenticated", 401, "unauthorized"],
  ["not_text", 422, "invalid_input"],
  ["unavailable", 503, "unavailable"],
] as const)("a database answer %s is %i and compares nothing", async (status, code, name) => {
  readSources.mockResolvedValue({ status });
  expect(await outcome(get(await start()))).toEqual([code, name]);
  expect(compare).not.toHaveBeenCalled();
});

it.each([
  [{ status: "not_text" }, 422, "invalid_input"],
  [{ status: "too_large" }, 422, "too_large"],
  [{ status: "unavailable", reason: "document_unreadable" }, 503, "unavailable"],
] as const)("a comparison that ends as %o is %i", async (answer, code, name) => {
  compare.mockResolvedValue(answer);
  expect(await outcome(get(await start()))).toEqual([code, name]);
});

it("is unavailable when a port fails, and gives its places back", async () => {
  const base = await start();
  readSources.mockRejectedValueOnce(new Error("baza"));
  expect(await outcome(get(base))).toEqual([503, "unavailable"]);
  for (let n = 0; n <= OWN_REUSE_RUNNING_MAX; n += 1) {
    compare.mockRejectedValueOnce(new Error("pohrana"));
    expect(await outcome(get(base))).toEqual([503, "unavailable"]);
  }
  expect((await get(base)).status).toBe(200);
});

it("limits how often one person asks, apart from every other person", async () => {
  const base = await start();
  // A work the database refuses costs no place.
  readSources.mockResolvedValueOnce({ status: "not_found" });
  expect((await get(base)).status).toBe(404);
  for (let n = 0; n < OWN_REUSE_PER_WINDOW; n += 1) expect((await get(base)).status).toBe(200);
  const refused = await get(base);
  expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(await outcome(Promise.resolve(refused))).toEqual([429, "too_many_attempts"]);
  expect((await get(base, as("B"))).status).toBe(200);
});

it("lets one person compare once at a time, and the server a few, then frees the places", async () => {
  const base = await start();
  const waiting: ((answer: OwnReuseAnswer) => void)[] = [];
  compare.mockImplementation(() => new Promise((resolve) => waiting.push(resolve)));
  const first = [get(base, as("A")), get(base, as("B"))];
  expect(first).toHaveLength(OWN_REUSE_RUNNING_MAX);
  await vi.waitFor(() => expect(waiting).toHaveLength(OWN_REUSE_RUNNING_MAX));
  expect(await outcome(get(base, as("A")))).toEqual([429, "too_many_attempts"]);
  const busy = await get(base, as("C"));
  expect(Number(busy.headers.get("retry-after"))).toBeGreaterThan(0);
  expect(await outcome(Promise.resolve(busy))).toEqual([503, "unavailable"]);
  for (const answer of waiting) answer(OK);
  for (const response of await Promise.all(first)) expect(response.status).toBe(200);
  compare.mockResolvedValue(OK);
  for (const letter of ["A", "B", "C"]) expect((await get(base, as(letter))).status).toBe(200);
});

it("puts neither a text nor a work id in the log when the comparison fails", async () => {
  compare.mockResolvedValue({ status: "unavailable", reason: "document_unreadable" });
  await get(await start());
  const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
  expect(logged).toContain("student.work-own-reuse.get");
  expect(logged).not.toMatch(/novi|raniji|isti opis/u);
});
