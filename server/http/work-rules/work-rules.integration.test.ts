// SRV-PRAVILA-FAKULTETA: GET and PUT /api/v1/student/assignments/{id}/work-rules on a real
// server with the real pipeline, over a fake transaction. The database decides who may read and
// write (346-work-rules-choice.sql); here: what reaches it, and how its answers map. Invented
// values only.
import { Value } from "@sinclair/typebox/value";
import { afterEach, expect, it, vi } from "vitest";

import { WORK_RULES_REASONS, WORK_RULES_SOURCES, WorkRulesAnswer } from "../../contracts/index.ts";
import { RULES_REASONS, RULES_SOURCES, type WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createWorkRulesRoutesFor } from "./index.ts";

const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ORIGIN = "https://ductura.example.invalid";
const ID = "6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a4b";
const PATH = `/student/assignments/${ID}/work-rules`;
const WRITE = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

const failure = (code: string) => Object.assign(new Error(code), { code });

/** Rows of app.my_work_rules and app.my_submitted_rules_origin. */
const IN_FORCE = {
  profileId: null,
  source: "none",
  reason: "offered",
  confirmed: null,
  offered: ["efzg-zavrsni"],
};

async function serve(
  answer: object[] | Error,
  inForce: object = IN_FORCE,
  submitted: object[] = [],
) {
  const query = vi.fn(async (sql: string, values?: readonly unknown[]) => {
    void sql;
    void values;
    if (answer instanceof Error) throw answer;
    if (sql.includes("app.my_work_rules")) return [{ mayChoose: true, ...inForce }];
    if (sql.includes("app.my_submitted_rules_origin")) return submitted;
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
    routes: createWorkRulesRoutesFor({ withActor }),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1`;
  const get = (path = PATH, headers: Record<string, string> = { cookie: COOKIE }) =>
    fetch(`${base}${path}`, { headers });
  const put = (body: string, path = PATH, headers: Record<string, string> = WRITE) =>
    fetch(`${base}${path}`, { method: "PUT", headers, body });
  return { get, put, query };
}

it("reads unit while nothing is stored, and the stored choice after a save", async () => {
  const unit = await serve([{ mode: "unit", profileId: null }]);
  const read = await unit.get();
  expect(read.status).toBe(200);
  expect(read.headers.get("cache-control")).toBe("no-store");
  expect(await read.json()).toEqual({
    mode: "unit",
    profileId: null,
    inForce: IN_FORCE,
    mayChoose: true,
    submitted: null,
  });
  expect(unit.query).toHaveBeenCalledWith(expect.stringContaining("work_rules_choice_of"), [ID]);
  await running?.close();

  const other = await serve([{ mode: "other", profileId: "efzg-zavrsni" }]);
  const saved = await other.put(JSON.stringify({ mode: "other", profileId: "efzg-zavrsni" }));
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({ mode: "other", profileId: "efzg-zavrsni" });
  expect(other.query).toHaveBeenCalledWith(expect.stringContaining("save_work_rules_choice"), [
    ID,
    "other",
    "efzg-zavrsni",
  ]);
});

it("reads an upper-case id as its lower-case form", async () => {
  const { get, query } = await serve([{ mode: "free", profileId: null }]);
  expect((await get(`/student/assignments/${ID.toUpperCase()}/work-rules`)).status).toBe(200);
  expect(query).toHaveBeenCalledWith(expect.any(String), [ID]);
});

it.each([
  ["an unknown field (a lock)", { mode: "unit", locked: true }],
  ["other without a profile", { mode: "other" }],
  ["unit with a profile", { mode: "unit", profileId: "efzg-zavrsni" }],
  ["free with a profile", { mode: "free", profileId: "efzg-zavrsni" }],
  ["a profile outside the catalogue", { mode: "other", profileId: "izmisljeni-fakultet-zavrsni" }],
  ["a profile id that is no slug", { mode: "other", profileId: "EFZG zavrsni" }],
  ["a mode outside the three", { mode: "teacher" }],
  ["no mode", {}],
  ["a list", []],
])("answers 422 for %s before any SQL", async (_name, body) => {
  const { put, query } = await serve([]);
  const response = await put(JSON.stringify(body));
  expect(response.status).toBe(422);
  expect(query).not.toHaveBeenCalled();
});

it("refuses a malformed id, a missing session, a foreign origin and a wrong type before any SQL", async () => {
  const { get, put, query } = await serve([]);
  expect((await get("/student/assignments/nije-id/work-rules")).status).toBe(404);
  expect((await put('{"mode":"free"}', "/student/assignments/nije-id/work-rules")).status).toBe(
    404,
  );
  expect((await get(PATH, {})).status).toBe(401);
  expect(
    (await put('{"mode":"free"}', PATH, { origin: ORIGIN, "content-type": "application/json" }))
      .status,
  ).toBe(401);
  expect(
    (await put('{"mode":"free"}', PATH, { ...WRITE, origin: "https://drugo.example.invalid" }))
      .status,
  ).toBe(403);
  expect(
    (await put('{"mode":"free"}', PATH, { ...WRITE, "content-type": "text/plain" })).status,
  ).toBe(415);
  expect((await put('{"mode":', PATH)).status).toBe(400);
  expect(query).not.toHaveBeenCalled();
});

it.each([
  ["ZD403", 404],
  ["ZD401", 401],
])("answers %s of the database as %i on read and write", async (code, status) => {
  const { get, put } = await serve(failure(code));
  expect((await get()).status).toBe(status);
  expect((await put('{"mode":"free"}')).status).toBe(status);
});

it("answers 503 for a failure or a row of another shape, without the detail", async () => {
  const broken = await serve(new Error("secret detail"));
  const response = await broken.get();
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("secret detail");
  expect((await broken.put('{"mode":"free"}')).status).toBe(503);
  await running?.close();

  const odd = await serve([{ mode: "locked", profileId: null }]);
  expect((await odd.get()).status).toBe(503);
  expect((await odd.put('{"mode":"free"}')).status).toBe(503);
});

// FAK-3-SRV, part 3 (attack plan Ductus#2098): where the rules come from, for the student alone.
it("names the same sources and reasons as the contract", () => {
  expect(RULES_SOURCES).toEqual(WORK_RULES_SOURCES);
  expect(RULES_REASONS).toEqual(WORK_RULES_REASONS);
});

it("says what the submission recorded, and when that is not known", async () => {
  const held = {
    profileId: "efzg-zavrsni",
    source: "faculty",
    reason: null,
    confirmed: false,
    offered: ["efzg-zavrsni"],
  };
  for (const submitted of [
    { source: "faculty", reason: null },
    { source: null, reason: "not_computed" },
    { source: null, reason: null },
  ]) {
    const { get } = await serve([{ mode: "unit", profileId: null }], held, [submitted]);
    const body: unknown = await (await get()).json();
    expect(body).toMatchObject({ inForce: held, submitted });
    expect(Value.Check(WorkRulesAnswer, body)).toBe(true);
    await running?.close();
    running = undefined;
  }
});

it("tells a member of a team that another member holds the choice", async () => {
  const { get } = await serve([{ mode: "unit", profileId: null }], {
    ...IN_FORCE,
    mayChoose: false,
  });
  const body: unknown = await (await get()).json();
  expect(body).toMatchObject({ mayChoose: false });
  expect(Value.Check(WorkRulesAnswer, body)).toBe(true);
});

it.each([
  ["a profile without a source", { ...IN_FORCE, profileId: "efzg-zavrsni", confirmed: true }],
  ["no profile and no reason", { ...IN_FORCE, reason: null }],
  ["an unknown reason", { ...IN_FORCE, reason: "secret detail" }],
  ["no word on who holds the choice", { ...IN_FORCE, mayChoose: null }],
  ["no list of offers", { ...IN_FORCE, offered: null }],
])("answers 503 for %s, without its detail", async (_name, inForce) => {
  const { get } = await serve([{ mode: "unit", profileId: null }], inForce);
  const response = await get();
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("secret detail");
});
