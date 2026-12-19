// The three routes of SRV-STU-PLAN on a real server with the real pipeline, over a fake port: the
// edge (401, 403, 404, 415, 400, 422, 409, 503), the query of the automatic plan and what the port
// is asked. Who may is the database's (db/main/tests/359-student-task-plan.sql). All values are
// invented.
import { afterEach, describe, expect, it, vi } from "vitest";

import type { StudentTaskPlanPort } from "../../database/index.ts";
import { createDatabases, createLayers, type Running, startServer } from "../index.ts";

import { createStudentTaskPlanRoutes } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const ID = "00000000-0000-4000-8000-0000000b7f01";
const BASE = `/api/v1/student/assignments/${ID}/plan`;
const COOKIE = { cookie: `__Host-ductus_session=${"D".repeat(43)}` };
const WRITE_HEADERS = {
  ...COOKIE,
  origin: ORIGIN,
  "sec-fetch-site": "same-origin",
  "content-type": "application/json",
};
const STEPS = [{ id: "s1", text: "Izmišljeni korak", done: false, day: "2027-01-05" }];
const PLAN = { steps: STEPS, stateVersion: "3" };

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

function port(overrides: Partial<StudentTaskPlanPort> = {}) {
  const fake = {
    read: vi.fn(async () => ({ status: "ok", plan: PLAN }) as const),
    write: vi.fn(async () => ({ status: "ok", plan: PLAN }) as const),
    suggest: vi.fn(
      async () =>
        ({
          status: "ok",
          suggestion: { status: "no_goal", today: "2026-12-28", deadlineDay: "2027-01-03" },
        }) as const,
    ),
    ...overrides,
  } satisfies StudentTaskPlanPort;
  return fake;
}

async function start(fake: StudentTaskPlanPort, touch = vi.fn(async () => undefined)) {
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createStudentTaskPlanRoutes({ port: fake, recordActivity: touch }),
  });
  return { url: `http://127.0.0.1:${running.port}`, touch };
}

const put = (url: string, body: unknown, headers: Record<string, string> = WRITE_HEADERS) =>
  fetch(url, {
    method: "PUT",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

describe("GET plan", () => {
  it("answers the plan, uncached, for the id and session it was asked with", async () => {
    const fake = port();
    const { url } = await start(fake);
    const response = await fetch(url + BASE, { headers: COOKIE });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(PLAN);
    expect(fake.read).toHaveBeenCalledWith("D".repeat(43), ID);
  });

  it.each([
    ["not_found", 404],
    ["unauthenticated", 401],
    ["unavailable", 503],
  ] as const)("maps %s to %s", async (status, code) => {
    const { url } = await start(port({ read: async () => ({ status }) }));
    expect((await fetch(url + BASE, { headers: COOKIE })).status).toBe(code);
  });

  it("is 401 without a session, 403 across sites, and 404 for a malformed id without asking", async () => {
    const fake = port();
    const { url } = await start(fake);
    expect((await fetch(url + BASE)).status).toBe(401);
    expect(
      (await fetch(url + BASE, { headers: { ...COOKIE, "sec-fetch-site": "cross-site" } })).status,
    ).toBe(403);
    expect(
      (await fetch(`${url}/api/v1/student/assignments/nije-id/plan`, { headers: COOKIE })).status,
    ).toBe(404);
    expect(fake.read).not.toHaveBeenCalled();
  });

  it("is 503 for a throw and for an answer outside the contract", async () => {
    const throwing = await start(
      port({
        read: async () => {
          throw new Error("izmišljena greška");
        },
      }),
    );
    expect((await fetch(throwing.url + BASE, { headers: COOKIE })).status).toBe(503);
    await running?.close();
    const wrong = await start(
      port({ read: async () => ({ status: "ok", plan: { steps: [], stateVersion: 3 } }) as never }),
    );
    expect((await fetch(wrong.url + BASE, { headers: COOKIE })).status).toBe(503);
  });
});

describe("PUT plan", () => {
  it("writes the plan at the version given and records the activity", async () => {
    const fake = port();
    const { url, touch } = await start(fake);
    const response = await put(url + BASE, { expectedStateVersion: "2", steps: STEPS });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(PLAN);
    expect(fake.write).toHaveBeenCalledWith("D".repeat(43), ID, "2", STEPS);
    expect(touch).toHaveBeenCalledOnce();
  });

  it.each([
    ["conflict", 409],
    ["not_found", 404],
    ["invalid", 422],
    ["unauthenticated", 401],
    ["unavailable", 503],
  ] as const)("maps %s to %s and records nothing", async (status, code) => {
    const { url, touch } = await start(port({ write: async () => ({ status }) }));
    expect((await put(url + BASE, { expectedStateVersion: "0", steps: [] })).status).toBe(code);
    expect(touch).not.toHaveBeenCalled();
  });

  it.each([
    ["no version", { steps: [] }],
    ["a version as a number", { expectedStateVersion: 2, steps: [] }],
    ["a version with a sign", { expectedStateVersion: "-1", steps: [] }],
    ["a version of 20 digits", { expectedStateVersion: "12345678901234567890", steps: [] }],
    ["an extra key", { expectedStateVersion: "0", steps: [], x: 1 }],
    ["a step with an extra key", { expectedStateVersion: "0", steps: [{ ...STEPS[0], x: 1 }] }],
    [
      "a day that is not a date",
      { expectedStateVersion: "0", steps: [{ ...STEPS[0], day: "5.1.2027" }] },
    ],
    ["an empty text", { expectedStateVersion: "0", steps: [{ ...STEPS[0], text: "" }] }],
    [
      "a text of 121 characters",
      { expectedStateVersion: "0", steps: [{ ...STEPS[0], text: "ž".repeat(121) }] },
    ],
    [
      "21 steps",
      {
        expectedStateVersion: "0",
        steps: Array.from({ length: 21 }, (_, i) => ({ id: `s${i}`, text: "T", done: false })),
      },
    ],
  ])("is 422 for %s, before the port", async (_name, body) => {
    const fake = port();
    const { url } = await start(fake);
    expect((await put(url + BASE, body)).status).toBe(422);
    expect(fake.write).not.toHaveBeenCalled();
  });

  it("is 401 without a session, 415 for another media type, 400 for broken JSON, 403 across sites", async () => {
    const fake = port();
    const { url } = await start(fake);
    const body = { expectedStateVersion: "0", steps: [] };
    const anonymous: Record<string, string> = { ...WRITE_HEADERS };
    delete anonymous.cookie;
    expect((await put(url + BASE, body, anonymous)).status).toBe(401);
    expect(
      (
        await put(url + BASE, JSON.stringify(body), {
          ...WRITE_HEADERS,
          "content-type": "text/plain",
        })
      ).status,
    ).toBe(415);
    expect((await put(url + BASE, '{"expectedStateVersion":', WRITE_HEADERS)).status).toBe(400);
    expect(
      (await put(url + BASE, body, { ...WRITE_HEADERS, "sec-fetch-site": "cross-site" })).status,
    ).toBe(403);
    expect(
      (await put(url + BASE, body, { ...WRITE_HEADERS, origin: "https://drugo.example.invalid" }))
        .status,
    ).toBe(403);
    expect(fake.write).not.toHaveBeenCalled();
  });

  it("is 404 for a malformed id without asking the port", async () => {
    const fake = port();
    const { url } = await start(fake);
    const response = await put(`${url}/api/v1/student/assignments/nije-id/plan`, {
      expectedStateVersion: "0",
      steps: [],
    });
    expect(response.status).toBe(404);
    expect(fake.write).not.toHaveBeenCalled();
  });
});

describe("GET plan/suggestion", () => {
  it("asks the port for the word goal of the query, or none", async () => {
    const fake = port();
    const { url } = await start(fake);
    await fetch(`${url}${BASE}/suggestion?wordGoal=3000`, { headers: COOKIE });
    await fetch(`${url}${BASE}/suggestion`, { headers: COOKIE });
    expect(fake.suggest).toHaveBeenNthCalledWith(1, "D".repeat(43), ID, 3000);
    expect(fake.suggest).toHaveBeenNthCalledWith(2, "D".repeat(43), ID, null);
  });

  it.each([
    "?wordGoal=0",
    "?wordGoal=1000001",
    "?wordGoal=tri",
    "?wordGoal=",
    "?wordGoal=007",
    "?wordGoal=10&wordGoal=20",
    "?wordGoal=10&x=1",
    "?x=1",
  ])("is 422 for %s, before the port", async (query) => {
    const fake = port();
    const { url } = await start(fake);
    const response = await fetch(`${url}${BASE}/suggestion${query}`, { headers: COOKIE });
    expect(response.status).toBe(422);
    expect(fake.suggest).not.toHaveBeenCalled();
  });

  it("answers a planned suggestion uncached and maps the failures", async () => {
    const suggestion = {
      status: "planned",
      wordGoal: 2,
      today: "2026-12-28",
      deadlineDay: "2026-12-29",
      steps: [
        { day: "2026-12-28", words: 1 },
        { day: "2026-12-29", words: 2 },
      ],
    } as const;
    const ok = await start(port({ suggest: async () => ({ status: "ok", suggestion }) }));
    const response = await fetch(`${ok.url}${BASE}/suggestion?wordGoal=2`, { headers: COOKIE });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(suggestion);
    await running?.close();
    const missing = await start(port({ suggest: async () => ({ status: "not_found" }) }));
    expect((await fetch(`${missing.url}${BASE}/suggestion`, { headers: COOKIE })).status).toBe(404);
    await running?.close();
    const wrong = await start(
      port({
        suggest: async () =>
          ({ status: "ok", suggestion: { status: "planned", steps: [] } }) as never,
      }),
    );
    expect((await fetch(`${wrong.url}${BASE}/suggestion`, { headers: COOKIE })).status).toBe(503);
  });
});
