import { afterEach, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createRepositoryDetailsRoutesFor } from "./index.ts";

// ED-NOV-02-SRV: the adapter over a scripted database. Every person and id is invented.
const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ORIGIN = "https://ductura.example.invalid";
const DOC = "doc-izmisljeni-zavrsni-1";
const ASSIGNMENT = "00000000-0000-4000-8000-0000000000b1";

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Answer = object[] | Error;
async function serve(...answers: Answer[]) {
  await running?.close();
  const query = vi.fn(async (_sql: string, _values?: readonly unknown[]) => {
    const answer = answers.shift() ?? [];
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const withActor: WithActor = (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        const rows = await query(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createRepositoryDetailsRoutesFor({ withActor }),
  });
  const url = `http://127.0.0.1:${running.port}/api/v1/works/${DOC}/repository-details`;
  const put = (
    body: unknown,
    headers: Record<string, string> = { cookie: COOKIE },
    contentType = "application/json",
  ) =>
    fetch(url, {
      method: "PUT",
      headers: { origin: ORIGIN, "content-type": contentType, ...headers },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  const get = (headers: Record<string, string> = { cookie: COOKIE }) => fetch(url, { headers });
  return { put, get, query };
}

const sqlError = (code: string) => Object.assign(new Error("refused"), { code });
const EMPTY = {
  language: null,
  titles: [],
  abstracts: [],
  keywords: [],
  funding: null,
  statement: null,
  access: null,
};
const DETAILS = {
  ...EMPTY,
  language: "hr",
  titles: [{ language: "hr", text: "Pamćenje pri učenju" }],
  abstracts: [{ language: "hr", text: "Prvi odlomak.\nDrugi odlomak." }],
  keywords: [{ language: "en", words: ["memory", "learning"] }],
  access: { kind: "embargo", until: "2028-02-29", licence: null },
};
const kept = (details: unknown, version: string) => [
  { assignmentId: ASSIGNMENT, details, version },
];

it("reads an empty record at version 0 while nothing was saved", async () => {
  const { get, query } = await serve(kept(null, "0"));
  const response = await get();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ version: 0, details: EMPTY, required: [] });
  expect(query.mock.calls[0]?.[1]).toEqual([DOC]);
});

it("reads what was kept", async () => {
  const { get } = await serve(kept(DETAILS, "3"));
  expect(await (await get()).json()).toEqual({ version: 3, details: DETAILS, required: [] });
});

it("saves the record without the version in it, and answers it as kept", async () => {
  const { put, query } = await serve([], kept(DETAILS, "4"));
  const response = await put({ expectedVersion: 3, ...DETAILS });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ version: 4, details: DETAILS, required: [] });
  const [documentId, version, details] = query.mock.calls[0]![1]!;
  expect([documentId, version, JSON.parse(details as string)]).toEqual([DOC, 3, DETAILS]);
});

it("normalises the letters before the database sees them", async () => {
  const { put, query } = await serve([], kept(DETAILS, "1"));
  const title = "Pamćenje pri učenju";
  const sent = { ...DETAILS, titles: [{ language: "hr", text: title.normalize("NFD") }] };
  expect((await put({ expectedVersion: 0, ...sent })).status).toBe(200);
  expect(JSON.parse(query.mock.calls[0]![1]![2] as string)).toMatchObject({
    titles: [{ text: title.normalize("NFC") }],
  });
});

it.each([
  ["no version", { ...DETAILS }],
  ["a negative version", { expectedVersion: -1, ...DETAILS }],
  ["an unknown field", { expectedVersion: 0, ...DETAILS, author: "x" }],
  ["a missing field", { expectedVersion: 0, ...DETAILS, access: undefined }],
  ["a blank title", { expectedVersion: 0, ...DETAILS, titles: [{ language: "hr", text: "  " }] }],
  [
    "a title in two lines",
    { expectedVersion: 0, ...DETAILS, titles: [{ language: "hr", text: "a\nb" }] },
  ],
  ["a language in capitals", { expectedVersion: 0, ...DETAILS, language: "HR" }],
  [
    "no word in a language",
    { expectedVersion: 0, ...DETAILS, keywords: [{ language: "hr", words: [] }] },
  ],
  ["open access without a licence", { expectedVersion: 0, ...DETAILS, access: { kind: "open" } }],
  [
    "an embargo without a day",
    { expectedVersion: 0, ...DETAILS, access: { kind: "embargo", licence: null } },
  ],
])("refuses %s with 422 before the database", async (_name, body) => {
  const { put, query } = await serve();
  expect((await put(body)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});

it.each([
  ["ZD401", 401, "unauthorized"],
  ["ZD404", 404, "not_found"],
  ["ZD409", 409, "conflict"],
  ["ZD422", 422, "invalid_input"],
  ["XX000", 503, "unavailable"],
])("maps %s from the write to %i", async (code, status, word) => {
  const { put } = await serve(sqlError(code));
  const response = await put({ expectedVersion: 0, ...DETAILS });
  expect(response.status).toBe(status);
  expect(((await response.json()) as { error: string }).error).toBe(word);
});

it("a read answers only the errors of its contract", async () => {
  expect((await (await serve(sqlError("ZD404"))).get()).status).toBe(404);
  // A stray conflict is a fault.
  expect((await (await serve(sqlError("ZD409"))).get()).status).toBe(503);
});

it("needs a session", async () => {
  const { put, get, query } = await serve();
  expect((await get({})).status).toBe(401);
  expect((await put({ expectedVersion: 0, ...DETAILS }, {})).status).toBe(401);
  expect(query).not.toHaveBeenCalled();
});

it("a body that is not JSON is 415 or 400", async () => {
  const { put, query } = await serve();
  expect((await put("title=x", { cookie: COOKIE }, "text/plain")).status).toBe(415);
  expect((await put("{")).status).toBe(400);
  expect(query).not.toHaveBeenCalled();
});
