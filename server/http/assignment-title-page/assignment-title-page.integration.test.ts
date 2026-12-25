// ED-POCETNI-PAPIR-SRV: the title-page route over a fake withActor. Every name and id is invented.
import { afterEach, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createAssignmentTitlePageRoutesFor } from "./index.ts";

const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ORIGIN = "https://ductura.example.invalid";
const ID = "6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a4b";
const GET = `/student/assignments/${ID}/title-page`;
const ROW = {
  university: null,
  faculty: "Demo fakultet (test)",
  workType: "seminar_paper",
  mentor: "Vesna Vesnić",
  author: null,
  year: 2027,
  profileId: "efzg-diplomski",
};

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Answer = (sql: string, values?: readonly unknown[]) => object[] | Error;

async function serve(answer: Answer) {
  await running?.close();
  const query = vi.fn(async (sql: string, values?: readonly unknown[]) => {
    const rows = answer(sql, values);
    if (rows instanceof Error) throw rows;
    return rows;
  });
  const withActor: WithActor = (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        // LEKTA-PRAVILA-PRI-PREDAJI: a work in progress has no recorded rules.
        if (sql.includes("app.my_submitted_rules(")) return { rows: [], rowCount: 0 };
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
    routes: createAssignmentTitlePageRoutesFor({ withActor }),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1`;
  const send = (path: string) => fetch(`${base}${path}`, { headers: { cookie: COOKIE } });
  return { send, query };
}

const failure = (code: string) => Object.assign(new Error(code), { code });

it("reads the title page for the student", async () => {
  const { send, query } = await serve(() => [ROW]);
  const response = await send(GET);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    titlePageValues: {
      university: null,
      faculty: "Demo fakultet (test)",
      workType: "seminar_paper",
      mentor: "Vesna Vesnić",
      author: null,
      place: null,
      year: 2027,
    },
    titlePageRequired: true,
  });
  expect(query.mock.calls[0]![1]).toEqual([ID]);
});

it("answers a refusal as 404 and a malformed id without asking the database", async () => {
  const stranger = await serve(() => failure("ZD403"));
  expect((await stranger.send(GET)).status).toBe(404);
  const { send, query } = await serve(() => [ROW]);
  expect((await send("/student/assignments/nije-uuid/title-page")).status).toBe(404);
  expect(query).not.toHaveBeenCalled();
});

it("maps ZD401 and ZD422", async () => {
  expect((await (await serve(() => failure("ZD401"))).send(GET)).status).toBe(401);
  expect((await (await serve(() => failure("ZD422"))).send(GET)).status).toBe(422);
});

it("refuses a query and a missing session", async () => {
  const { send, query } = await serve(() => [ROW]);
  expect((await send(`${GET}?x=1`)).status).toBe(422);
  expect(query).not.toHaveBeenCalled();
  const anonymous = await fetch(`http://127.0.0.1:${running!.port}/api/v1${GET}`);
  expect(anonymous.status).toBe(401);
});

it("answers 503 without detail for an unexpected failure or a row outside the shape", async () => {
  const thrown = await serve(() => new Error("secret detail"));
  const response = await thrown.send(GET);
  expect(response.status).toBe(503);
  expect(await response.text()).not.toContain("secret detail");
  expect((await (await serve(() => [{ ...ROW, year: 0 }])).send(GET)).status).toBe(503);
  expect((await (await serve(() => [{ ...ROW, faculty: "x".repeat(600) }])).send(GET)).status).toBe(
    503,
  );
});
