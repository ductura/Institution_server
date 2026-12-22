// The faculty's AI levels on a real server with the real pipeline, over a fake
// withActor: the refusals the real RPCs never answer themselves. A media type
// other than JSON (415), a body that is not JSON (400), a query on the read
// (422), a text with NUL or a lone surrogate (422), all before the database is
// asked, and 503 for a database that fails or answers outside the contract.
// ai-levels.pg.integration.test.ts covers the real RPCs. All values are invented.
import { afterEach, describe, expect, it, vi } from "vitest";

import type { WithActor } from "../database/index.ts";

import { createAiLevelRoutes } from "./ai-levels.ts";
import { createDatabases, createLayers, type Running, startServer } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const NAMES = {
  nameHr: "Jezična pomoć",
  nameEn: "Language help",
  descriptionHr: "Prvi redak.\nDrugi redak.",
  descriptionEn: "Proofreading and translation only.",
};
const LEVEL = {
  key: "jezik",
  ...NAMES,
  aiPolicy: "partially_allowed",
  aiPurposes: ["proofreading"],
  lektaAllowed: true,
  aiTextWithDeclaration: false,
  declarationRequired: true,
};
const WRITES = [
  { name: "POST", method: "POST", path: "", body: LEVEL },
  { name: "PUT", method: "PUT", path: "/jezik", body: NAMES },
] as const;

let running: Running | undefined;
/** The values of every statement the routes sent. */
const asked: (readonly unknown[])[] = [];
let answer: () => Promise<unknown[]> = async () => [{ done: true }];

const withActor: WithActor = (_token, run) =>
  run({
    async query<Row>(_text: string, values?: readonly unknown[]) {
      asked.push(values ?? []);
      const rows = (await answer()) as Row[];
      return { rows, rowCount: rows.length };
    },
  });

afterEach(async () => {
  asked.length = 0;
  answer = async () => [{ done: true }];
  vi.restoreAllMocks();
  await running?.close();
  running = undefined;
});

async function send(
  method: string,
  path: string,
  body?: string,
  type: string | null = "application/json",
) {
  running ??= await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createAiLevelRoutes({ withActor }),
  });
  const got = await fetch(`http://127.0.0.1:${running.port}/api/v1/institution/ai-levels${path}`, {
    method,
    headers: {
      cookie: `__Host-ductus_session=${"i".repeat(43)}`,
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      ...(body === undefined || type === null ? {} : { "content-type": type }),
    },
    // Bytes, so that fetch adds no content type of its own.
    ...(body === undefined ? {} : { body: Buffer.from(body) }),
  });
  return { status: got.status, body: (await got.json()) as Record<string, unknown> };
}

describe.each(WRITES)("$name of an AI level", ({ method, path, body }) => {
  it("stores the body it is sent, with line breaks and characters outside the BMP", async () => {
    const text = { ...body, nameHr: "Jezik 📚", descriptionHr: "Prvi 📚\ndrugi." };
    expect((await send(method, path, JSON.stringify(text))).status).toBe(200);
    expect(asked).toHaveLength(1);
    expect(asked[0]?.slice(1, 5)).toEqual([
      text.nameHr,
      text.nameEn,
      text.descriptionHr,
      text.descriptionEn,
    ]);
  });

  it.each(["text/plain", "application/x-www-form-urlencoded", null])(
    "is 415 for the media type %s",
    async (type) => {
      expect(await send(method, path, JSON.stringify(body), type)).toMatchObject({
        status: 415,
        body: { code: "unsupported_media_type" },
      });
      expect(asked).toEqual([]);
    },
  );

  it.each(["", "{", "{'key': 1}"])("is 400 for a body that is not JSON: %j", async (raw) => {
    expect(await send(method, path, raw)).toMatchObject({
      status: 400,
      body: { code: "invalid_json" },
    });
    expect(asked).toEqual([]);
  });

  describe.each(["nameHr", "nameEn", "descriptionHr", "descriptionEn"])("%s", (field) => {
    it.each([
      ["NUL", "a\u0000b"],
      ["a lone high surrogate", "a\uD83Db"],
      ["a lone low surrogate", "a\uDCDAb"],
      ["a surrogate at the end", "a\uD83D"],
    ])("with %s is 422 and never asks the database", async (_name, text) => {
      expect(await send(method, path, JSON.stringify({ ...body, [field]: text }))).toMatchObject({
        status: 422,
        body: { code: "invalid_input" },
      });
      expect(asked).toEqual([]);
    });
  });
});

describe("the read of the AI levels", () => {
  it("is 422 for any query parameter and never asks the database", async () => {
    for (const query of ["?faculty=demo", "?faculty=", "?a"])
      expect(await send("GET", query)).toMatchObject({
        status: 422,
        body: { code: "invalid_input" },
      });
    expect(asked).toEqual([]);
  });
});

describe("503 unavailable", () => {
  const ALL = [
    { name: "GET", method: "GET", path: "", body: undefined },
    ...WRITES,
    { name: "retire", method: "POST", path: "/jezik/retire", body: undefined },
  ];
  it.each(ALL)("$name when the database fails", async ({ method, path, body }) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    answer = async () => {
      throw Object.assign(new Error("izmišljen kvar baze"), { code: "57P01" });
    };
    const got = await send(method, path, body && JSON.stringify(body));
    expect(got).toMatchObject({ status: 503, body: { code: "unavailable" } });
    expect(JSON.stringify(got.body)).not.toContain("izmišljen");
    expect(asked).toHaveLength(1);
  });

  it.each(ALL)("$name for an answer outside the contract", async ({ method, path, body }) => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    answer = async () => [{ done: "da", levels: [{ key: "jezik" }] }];
    expect(await send(method, path, body && JSON.stringify(body))).toMatchObject({
      status: 503,
      body: { code: "unavailable" },
    });
  });
});
