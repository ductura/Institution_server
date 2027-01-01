import type { TSchema } from "@sinclair/typebox";
import { Value } from "@sinclair/typebox/value";
import { afterEach, expect, it, vi } from "vitest";

import { withRefs } from "../../../test-support/work-ref/index.ts";
import { ROUTES } from "../../contracts/index.ts";
import { createWorkFiles, type WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createWorkFileRoutesFor } from "./index.ts";

const TOKEN = "E".repeat(43);
const DOCUMENT = "izmisljeni-rad-0001";
/** The label the work goes by while its assignment hides the students. */
const LABEL = "9b2f0c1d-7e6a-4c3b-8d5e-1f2a3b4c5d6e";
const FILE = "ab".repeat(32);
const NOT_FOUND = ROUTES.find((route) => route.id === "work.submitted-file.get")!.errors.find(
  (e) => e.status === 404,
)!;

let running: Running | undefined;
const stop = async () => {
  const server = running;
  running = undefined;
  await server?.close();
};
afterEach(stop);

const refusal = (code: string) => Object.assign(new Error("refused"), { code });
type Query = (sql: string, values?: readonly unknown[]) => Promise<Record<string, unknown>[]>;

function actor(query: Query) {
  const spy = vi.fn(query);
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        const rows = await spy(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  return { spy, withActor: withRefs(withActor, { [LABEL]: DOCUMENT }) };
}

async function fixture(query: Query) {
  const { spy, withActor } = actor(query);
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: "https://ductura.example.invalid" }),
    routes: createWorkFileRoutesFor({ withActor }),
  });
  const get = (documentId: string, file: string, cookie = true) =>
    fetch(
      `http://127.0.0.1:${running!.port}/api/v1/works/${documentId}/submitted-files/${file}`,
      cookie ? { headers: { cookie: `__Host-ductus_session=${TOKEN}` } } : {},
    );
  return { get, spy };
}

it("names the revision the file shows, by the id and by the label of the work", async () => {
  const { get, spy } = await fixture(async () => [{ revision: "2" }]);
  for (const id of [DOCUMENT, LABEL]) {
    const response = await get(id, FILE);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({ revision: 2 });
    expect(spy).toHaveBeenLastCalledWith(expect.stringContaining("app.submitted_file_revision("), [
      DOCUMENT,
      FILE,
    ]);
  }
});

it("refuses another file, and says so only to a reader of the work", async () => {
  const other = await fixture(async () => [{ revision: null }]);
  const response = await other.get(DOCUMENT, FILE);
  expect(response.status).toBe(404);
  const body: unknown = await response.json();
  expect(body).toMatchObject({ error: "not_found", reason: "other_file" });
  expect(Value.Check(NOT_FOUND.body as TSchema, body)).toBe(true);
  await stop();

  const denied = await fixture(async () => {
    throw refusal("ZD403");
  });
  for (const id of [DOCUMENT, "rad%20s%20razmakom"]) {
    const plain = await denied.get(id, FILE);
    expect(plain.status).toBe(404);
    expect(await plain.json()).not.toHaveProperty("reason");
  }
});

it("answers 401 without a session and 422 for a value that is not a hash, without a query", async () => {
  const { get, spy } = await fixture(async () => [{ revision: "2" }]);
  expect((await get(DOCUMENT, FILE, false)).status).toBe(401);
  for (const bad of ["abc", FILE.toUpperCase(), `${FILE}%0A`, `${FILE}0`]) {
    expect((await get(DOCUMENT, bad)).status).toBe(422);
  }
  expect(spy).not.toHaveBeenCalled();
});

it("answers 401 for an ended session and 503 for a failure or a malformed row", async () => {
  const ended = await fixture(async () => {
    throw refusal("ZD401");
  });
  expect((await ended.get(DOCUMENT, FILE)).status).toBe(401);
  await stop();
  for (const rows of [[], [{ revision: "0" }], [{ revision: "dva" }], [{}]]) {
    const broken = await fixture(async () => rows);
    expect((await broken.get(DOCUMENT, FILE)).status).toBe(503);
    await stop();
  }
});

it("records an issued file, skips a caller outside the map and throws any other failure", async () => {
  const kept = actor(async () => []);
  await createWorkFiles(kept.withActor).issued(TOKEN, LABEL, "cd".repeat(32), FILE);
  expect(kept.spy).toHaveBeenCalledWith(expect.stringContaining("app.record_issued_work_file("), [
    DOCUMENT,
    "cd".repeat(32),
    FILE,
  ]);
  const failing = (code: string) =>
    createWorkFiles(
      actor(async () => {
        throw refusal(code);
      }).withActor,
    ).issued(TOKEN, DOCUMENT, "cd".repeat(32), FILE);
  await expect(failing("ZD403")).resolves.toBeUndefined();
  await expect(failing("ZD422")).rejects.toThrow("refused");
});
