// GET and POST /api/v1/institution/legal-holds/{holdId}/withheld-items (R-152)
// on a real server with the real pipeline, over a fake port: the vectors of the
// contract, a body with a text of the work, the 404 of a malformed hold id
// before the port, the lower-cased ids and 503 for an answer outside the
// contract. The framing vectors with their own length belong to the shared
// layers and are covered by their own tests. All values are invented.
import { readFileSync } from "node:fs";

import { afterEach, describe, expect, it } from "vitest";

import type { WithheldItems } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createWithheldItemRoutes } from "./index.ts";

type Vector = {
  name: string;
  code?: string;
  request: {
    params: { holdId: string };
    headers?: Record<string, string>;
    body?: Record<string, unknown>;
    rawBody?: string;
  };
  response: { status: number; body: Record<string, unknown> };
};
const vectorsOf = (id: string): Vector[] =>
  (
    JSON.parse(
      readFileSync(new URL(`../../contracts/vectors/${id}.json`, import.meta.url), "utf8"),
    ) as { vectors: Vector[] }
  ).vectors;
const LIST = vectorsOf("institution.withheld-items.get");
const RECORD = vectorsOf("institution.withheld-items.post");
const RECORDED = RECORD.find((v) => v.name === "recorded")!;
const HOLD = RECORDED.request.params.holdId;
const ITEM = RECORDED.response.body.itemId;
/** Not sendable by fetch (own framing): the shared layers cover them. */
const lowLevel = (v: Vector) => v.request.headers?.["content-length"] !== undefined;
/** Refused by the origin layer or the reader before the port. */
const framed = (v: Vector) =>
  ["unsupported-media-type", "origin-missing", "origin-mismatch", "cross-site"].includes(v.name);

let running: Running | undefined;
const calls: unknown[][] = [];
let answer: () => Promise<unknown>;

async function start() {
  const port = {
    list: (...args: unknown[]) => (calls.push(["list", ...args]), answer()),
    record: (...args: unknown[]) => (calls.push(["record", ...args]), answer()),
  } as unknown as WithheldItems;
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: createWithheldItemRoutes({
      items: port,
      recordActivity: async () => undefined,
      timeoutMs: 300,
    }),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/institution/legal-holds`;
  return {
    get: (v: Vector, holdId = v.request.params.holdId, more = {}) =>
      fetch(`${base}/${holdId}/withheld-items`, { headers: { ...v.request.headers, ...more } }),
    post: (v: Vector, body: unknown = v.request.body, holdId = v.request.params.holdId) =>
      fetch(`${base}/${holdId}/withheld-items`, {
        method: "POST",
        headers: v.request.headers ?? {},
        body: v.request.rawBody ?? JSON.stringify(body),
      }),
  };
}

afterEach(async () => {
  calls.length = 0;
  await running?.close();
  running = undefined;
});

const REFUSALS: ReadonlyMap<string, string> = new Map([
  ["unauthorized", "unauthenticated"],
  ["forbidden", "forbidden"],
  ["not_found", "not_found"],
  ["conflict", "conflict"],
  ["invalid_input", "invalid"],
]);
/** What the port answers for the response a vector expects. */
const portFor = (v: Vector) => async () => {
  if (v.response.status < 300) return { status: "ok", ...v.response.body };
  if (v.code === "unavailable") throw new Error("izmisljena greska");
  return { status: REFUSALS.get(v.code ?? "") };
};

async function expectAnswer(got: Response, v: Vector) {
  expect(got.status).toBe(v.response.status);
  const body = (await got.json()) as Record<string, unknown>;
  if (v.response.status < 300) expect(body).toEqual(v.response.body);
  else expect(body).toEqual({ ...v.response.body, requestId: got.headers.get("x-request-id") });
}

describe("institution.withheld-items.get", () => {
  it.each(LIST.map((v) => [v.name, v] as const))("vector %s", async (_name, v) => {
    answer = portFor(v);
    const { get } = await start();
    await expectAnswer(await get(v), v);
  });

  it("an item with a text beside the contract's fields is 503, not shown", async () => {
    const [first] = LIST[0]!.response.body.items as object[];
    answer = async () => ({ status: "ok", items: [{ ...first, note: "Izmišljeni tekst." }] });
    const { get } = await start();
    const got = await get(LIST[0]!);
    expect(got.status).toBe(503);
    expect(await got.text()).not.toContain("Izmišljeni");
  });

  it("a cross-site request and a malformed hold id never reach the port", async () => {
    const { get } = await start();
    expect((await get(LIST[0]!, HOLD, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await get(LIST[0]!, "nije-uuid")).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("sends the hold id in lower case", async () => {
    answer = async () => ({ status: "ok", items: [] });
    const { get } = await start();
    expect((await get(LIST[0]!, HOLD.toUpperCase())).status).toBe(200);
    expect(calls).toEqual([["list", expect.any(String), HOLD]]);
  });
});

describe("institution.withheld-items.post", () => {
  it.each(RECORD.filter((v) => !framed(v) && !lowLevel(v)).map((v) => [v.name, v] as const))(
    "vector %s",
    async (_name, v) => {
      answer = portFor(v);
      const { post } = await start();
      await expectAnswer(await post(v), v);
    },
  );

  it.each(RECORD.filter(framed).map((v) => [v.name, v] as const))(
    "framing vector %s never reaches the port",
    async (_name, v) => {
      const { post } = await start();
      const got = await post(v);
      expect(got.status).toBeGreaterThanOrEqual(400);
      expect(got.status).toBeLessThan(500);
      expect(calls).toEqual([]);
    },
  );

  it.each([
    ["a note", { note: "Izmišljena rečenica rada." }],
    ["the text of the item", { text: "Izmišljena rečenica rada." }],
    ["a sentence as the kind", { itemType: "Izmišljena rečenica rada." }],
    ["a sentence as the basis", { basis: "Izmišljena rečenica rada." }],
    ["a sentence as the date", { itemDate: "Izmišljena rečenica rada." }],
    ["a time beside the date", { itemDate: "2026-11-20T10:00:00.000Z" }],
    ["a key that is not a uuid", { requestKey: "nije-uuid" }],
  ])("a body with %s is 422 and reaches no port", async (_name, more) => {
    const { post } = await start();
    expect((await post(RECORDED, { ...RECORDED.request.body, ...more })).status).toBe(422);
    expect(calls).toEqual([]);
  });

  it("passes the fields, with the hold id and the key in lower case", async () => {
    answer = async () => ({ status: "ok", itemId: ITEM });
    const { post } = await start();
    const requestKey = "0F0F0F0F-0000-4000-8000-0000000000AB";
    const body = { ...RECORDED.request.body, requestKey };
    expect((await post(RECORDED, body, HOLD.toUpperCase())).status).toBe(201);
    expect(calls).toEqual([
      ["record", expect.any(String), HOLD, { ...body, requestKey: requestKey.toLowerCase() }],
    ]);
    calls.length = 0;
    expect((await post(RECORDED, body, "nije-uuid")).status).toBe(404);
    expect(calls).toEqual([]);
  });

  it("an answer outside the contract is 503", async () => {
    answer = async () => ({ status: "ok", itemId: "nije-uuid" });
    const { post } = await start();
    expect((await post(RECORDED)).status).toBe(503);
  });
});
