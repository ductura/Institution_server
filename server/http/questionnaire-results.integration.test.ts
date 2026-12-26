// The published results of a questionnaire (STE-UPI-1-SRV) on a real server with the real
// pipeline, over a fake store: a malformed id, a body, a foreign origin and a request without a
// session never reach the store, the database's refusals read as 401, 404 and 409, and an answer
// outside the contract (a sheet next to the totals, a count below the least number) is 503.
// Who may read what is proven in db/main/tests/513-questionnaire-results.sql. All values invented.
import { afterEach, describe, expect, it } from "vitest";

import { createDatabases, createLayers, type Running, startServer } from "./index.ts";
import {
  createQuestionnaireResultsRoutes,
  type QuestionnaireResultsPort,
} from "./questionnaire-results.ts";

const ORIGIN = "https://ductura.example.invalid";
const ID = "00000000-0000-4000-8000-0000000000b1";
const TOKEN = "izmisljeni-token-studenta-00000000000000001";
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const PUBLISH = `/teacher/questionnaires/${ID}/results`;
const READ = `/student/questionnaires/${ID}/results`;
const LIST = "/student/questionnaire-results";

const ITEM = {
  id: ID,
  courseId: "00000000-0000-4000-8000-0000000000c1",
  title: "Navike kompostiranja",
  publishedOn: "2026-12-01",
};
const QUESTION = {
  id: "00000000-0000-4000-8000-0000000000f1",
  order: 1,
  kind: "scale",
  text: "Koliko vam je važno?",
  answerCount: 12,
  options: null,
  steps: [
    { value: 1, count: 5 },
    { value: 2, count: 7 },
  ],
  mean: 1.58,
};
const RESULTS = { ...ITEM, responseCount: 12, questions: [QUESTION] };

let running: Running | undefined;
const calls: unknown[][] = [];
let reply: () => Promise<unknown> = async () => undefined;

async function start(): Promise<string> {
  const record =
    (name: string) =>
    (...args: unknown[]) => (calls.push([name, ...args]), reply());
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createQuestionnaireResultsRoutes({
      publishResults: record("publishResults"),
      withdrawResults: record("withdrawResults"),
      resultsDay: record("resultsDay"),
      resultsForStudent: record("resultsForStudent"),
      readResultsForStudent: record("readResultsForStudent"),
    } as unknown as QuestionnaireResultsPort),
  });
  return `http://127.0.0.1:${running.port}/api/v1`;
}

afterEach(async () => {
  calls.length = 0;
  reply = async () => undefined;
  await running?.close();
  running = undefined;
});

const send = (url: string, method: string, headers: Record<string, string> = {}, body?: string) =>
  fetch(url, {
    method,
    headers: {
      cookie: COOKIE,
      "sec-fetch-site": "same-origin",
      ...(method === "GET" ? {} : { origin: ORIGIN }),
      ...headers,
    },
    ...(body === undefined ? {} : { body }),
  });

const ROUTES = [
  ["POST", PUBLISH],
  ["GET", PUBLISH],
  ["GET", LIST],
  ["GET", READ],
  ["DELETE", PUBLISH],
] as const;

describe("the published results of a questionnaire", () => {
  it("publishes, withdraws, lists and reads as the store answers, without caching", async () => {
    const base = await start();
    reply = async () => "2026-12-01";
    const published = await send(`${base}${PUBLISH.replace(ID, ID.toUpperCase())}`, "POST");
    expect(published.status).toBe(200);
    expect(published.headers.get("cache-control")).toBe("no-store");
    expect(await published.json()).toEqual({ id: ID, publishedOn: "2026-12-01" });

    reply = async () => undefined;
    const withdrawn = await send(`${base}${PUBLISH}`, "DELETE");
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.headers.get("cache-control")).toBe("no-store");
    expect(await withdrawn.json()).toEqual({ id: ID, publishedOn: null });

    for (const day of ["2026-12-01", null]) {
      reply = async () => day;
      const state = await send(`${base}${PUBLISH}`, "GET");
      expect(state.headers.get("cache-control")).toBe("no-store");
      expect(await state.json()).toEqual({ id: ID, publishedOn: day });
    }

    reply = async () => [ITEM];
    const list = await send(`${base}${LIST}`, "GET");
    expect(list.headers.get("cache-control")).toBe("no-store");
    expect(await list.json()).toEqual({ questionnaires: [ITEM] });

    reply = async () => RESULTS;
    const read = await send(`${base}${READ}`, "GET");
    expect(read.headers.get("cache-control")).toBe("no-store");
    expect(await read.json()).toEqual(RESULTS);
    expect(calls).toEqual([
      ["publishResults", TOKEN, ID],
      ["withdrawResults", TOKEN, ID],
      ["resultsDay", TOKEN, ID],
      ["resultsDay", TOKEN, ID],
      ["resultsForStudent", TOKEN],
      ["readResultsForStudent", TOKEN, ID],
    ]);
  });

  it.each(ROUTES)("%s %s without a session is 401 and reaches no store", async (method, path) => {
    const base = await start();
    expect((await send(`${base}${path}`, method, { cookie: "" })).status).toBe(401);
    expect(calls).toEqual([]);
  });

  it.each(ROUTES)("%s %s from another site is 403 and reaches no store", async (method, path) => {
    const base = await start();
    const response = await send(`${base}${path}`, method, { "sec-fetch-site": "cross-site" });
    expect(response.status).toBe(403);
    expect(calls).toEqual([]);
  });

  it("a malformed id is 404 and reaches no store", async () => {
    const base = await start();
    for (const [method, path] of [ROUTES[0], ROUTES[1], ROUTES[3], ROUTES[4]]) {
      expect((await send(`${base}${path.replace(ID, "nije-uuid")}`, method)).status).toBe(404);
    }
    expect(calls).toEqual([]);
  });

  it.each(["POST", "DELETE"])(
    "a %s with a body is refused and reaches no store",
    async (method) => {
      const base = await start();
      const type = { "content-type": "application/json" };
      expect((await send(`${base}${PUBLISH}`, method, type, "{}")).status).toBe(413);
      expect(calls).toEqual([]);
    },
  );

  it.each([
    ["ZD401", 401],
    ["ZD404", 404],
    ["ZD409", 409],
    ["57P01", 503],
  ])("the database's %s reads as %i", async (code, status) => {
    const base = await start();
    reply = async () => {
      throw Object.assign(new Error("refused"), { code });
    };
    expect((await send(`${base}${PUBLISH}`, "POST")).status).toBe(status);
  });

  it.each([
    ["a sheet next to the totals", { ...RESULTS, rows: [{ n: 1 }] }],
    ["fewer sheets than the least number", { ...RESULTS, responseCount: 4 }],
    [
      "fewer answers than the least number",
      { ...RESULTS, questions: [{ ...QUESTION, answerCount: 4 }] },
    ],
    [
      "a small count of a step",
      {
        ...RESULTS,
        questions: [{ ...QUESTION, steps: [QUESTION.steps[0], { value: 2, count: 4 }] }],
      },
    ],
    ["a text of an answer", { ...RESULTS, questions: [{ ...QUESTION, answers: ["Nemam vrt."] }] }],
  ])("an answer with %s is 503", async (_name, answer) => {
    const base = await start();
    reply = async () => answer;
    const response = await send(`${base}${READ}`, "GET");
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("Nemam vrt");
  });
});
