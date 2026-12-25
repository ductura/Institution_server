// NF-STUDENT-OBJASNJENJE: the event explanation routes over a fake withActor:
// the cookie, the work id, the body as the declaration domain parses it, the
// statements and every outcome as the contract's status and body. Every value
// is invented.
import { afterEach, expect, it } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

import { createEventExplanationRoutesFor } from "./index.ts";

const TOKEN = "V".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ORIGIN = "https://ductura.example.invalid";
const DOCUMENT = "izmisljeni-rad-0001";
const ID = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c41";
const NEXT = "6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c42";
const AT = new Date("2026-12-09T09:15:00.123Z");
const BODY = { eventId: "pastes/0", context: "dictated", text: "Tekst sam diktirao i zalijepio." };

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Statement = { sql: string; values: readonly unknown[] | undefined };
type Answer = object[] | Error | ((sql: string) => object[] | Error);

async function serve(answer: Answer) {
  const statements: Statement[] = [];
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        statements.push({ sql, values });
        const given = typeof answer === "function" ? answer(sql) : answer;
        if (given instanceof Error) throw given;
        return { rows: given as Row[], rowCount: given.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createEventExplanationRoutesFor({ withActor: withRefs(withRefs(withActor)) }),
  });
  return {
    url: `http://127.0.0.1:${running.port}/api/v1/works/${DOCUMENT}/event-explanations`,
    statements,
    base: `http://127.0.0.1:${running.port}/api/v1/works`,
  };
}

const coded = (code: string) => Object.assign(new Error("izmišljeno"), { code });
const row = (over: Record<string, unknown> = {}) => ({
  id: ID,
  eventId: BODY.eventId,
  context: BODY.context,
  text: BODY.text,
  supersedes: null,
  createdAt: AT,
  ...over,
});
const write = (url: string, body: unknown, cookie: string | null = COOKIE) =>
  fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      ...(cookie === null ? {} : { cookie }),
    },
    body: JSON.stringify(body),
  });

it("lists the whole trail for whoever may read the work (200)", async () => {
  const { url, statements } = await serve([
    row({ text: null, context: "own_notes" }),
    row({ id: NEXT, supersedes: ID, createdAt: new Date("2026-12-09T09:20:00.000Z") }),
  ]);
  const response = await fetch(url, { headers: { cookie: COOKIE } });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    explanations: [
      {
        explanationId: ID,
        eventId: "pastes/0",
        context: "own_notes",
        text: null,
        supersedes: null,
        createdAt: "2026-12-09T09:15:00.123Z",
      },
      {
        explanationId: NEXT,
        eventId: "pastes/0",
        context: "dictated",
        text: BODY.text,
        supersedes: ID,
        createdAt: "2026-12-09T09:20:00.000Z",
      },
    ],
  });
  expect(statements).toHaveLength(1);
  expect(statements[0]?.sql).toContain("app.work_event_explanations($1::text)");
  expect(statements[0]?.values).toEqual([DOCUMENT]);
});

it("reads 401 without a session, 404 for another's or an unknown work, 503 when the database fails", async () => {
  const noSession = await serve([]);
  expect((await fetch(noSession.url)).status).toBe(401);
  expect(noSession.statements).toHaveLength(0);
  await running?.close();

  const other = await serve(coded("ZD403"));
  const response = await fetch(other.url, { headers: { cookie: COOKIE } });
  expect(response.status).toBe(404);
  expect(await response.json()).toMatchObject({ code: "not_found" });
  await running?.close();

  const expired = await serve(coded("ZD401"));
  expect((await fetch(expired.url, { headers: { cookie: COOKIE } })).status).toBe(401);
  await running?.close();

  const broken = await serve(new Error("izmišljeni pad"));
  expect((await fetch(broken.url, { headers: { cookie: COOKIE } })).status).toBe(503);
  await running?.close();

  const badRow = await serve([row({ context: "verdict" })]);
  expect((await fetch(badRow.url, { headers: { cookie: COOKIE } })).status).toBe(503);
});

it("adds an explanation for the owner (201) and passes the body as given", async () => {
  const { url, statements } = await serve([row({ id: NEXT, supersedes: ID })]);
  const response = await write(url, { ...BODY, supersedes: ID });
  expect(response.status).toBe(201);
  expect(await response.json()).toEqual({
    explanationId: NEXT,
    createdAt: "2026-12-09T09:15:00.123Z",
  });
  expect(statements).toHaveLength(1);
  expect(statements[0]?.sql).toContain("app.add_work_event_explanation(");
  expect(statements[0]?.values).toEqual([DOCUMENT, "pastes/0", "dictated", BODY.text, ID]);
});

it("adds a context without a text as null text and null supersedes", async () => {
  const { url, statements } = await serve([row({ text: null })]);
  const response = await write(url, { eventId: "pastes/0", context: "dictated" });
  expect(response.status).toBe(201);
  expect(statements[0]?.values).toEqual([DOCUMENT, "pastes/0", "dictated", null, null]);
});

it("refuses a bad body with 422 before the database", async () => {
  const { url, statements } = await serve([row()]);
  for (const body of [
    { eventId: "pastes/0", context: "other" },
    { eventId: "pastes/0", context: "suspicious" },
    { eventId: "pastes/0", context: "dictated", text: " rub" },
    { eventId: "pastes/0", context: "dictated", text: "a‮b" },
    { eventId: "pastes/0", context: "dictated", supersedes: "nije-id" },
    { eventId: "pastes/0", context: "dictated", verdict: "sumnjivo" },
    { context: "dictated" },
    ["pastes/0"],
  ]) {
    const response = await write(url, body);
    expect(response.status, JSON.stringify(body)).toBe(422);
  }
  expect(statements).toHaveLength(0);
});

it("answers 409 when the trail moved on, 422 when the database refuses the input", async () => {
  const conflict = await serve(coded("ZD409"));
  const response = await write(conflict.url, { ...BODY, supersedes: ID });
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code: "conflict" });
  await running?.close();

  const invalid = await serve(coded("ZD422"));
  expect((await write(invalid.url, BODY)).status).toBe(422);
});

it("tells a reader who is not the owner 403, anyone else the same 404 (C-23)", async () => {
  const reader = await serve((sql) =>
    sql.includes("add_work_event_explanation") ? coded("ZD403") : [],
  );
  const forbidden = await write(reader.url, BODY);
  expect(forbidden.status).toBe(403);
  expect(reader.statements.map((s) => s.sql.includes("work_event_explanations("))).toEqual([
    false,
    true,
  ]);
  await running?.close();

  const stranger = await serve(coded("ZD403"));
  const notFound = await write(stranger.url, BODY);
  expect(notFound.status).toBe(404);
  expect(await notFound.json()).toMatchObject({ code: "not_found" });
});

it("refuses no session (401), another media type (415), broken JSON (400) and a malformed work (404)", async () => {
  const { url, statements, base } = await serve([row()]);
  expect((await write(url, BODY, null)).status).toBe(401);
  const text = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "text/plain",
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      cookie: COOKIE,
    },
    body: JSON.stringify(BODY),
  });
  expect(text.status).toBe(415);
  const broken = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin: ORIGIN,
      "sec-fetch-site": "same-origin",
      cookie: COOKIE,
    },
    body: "{",
  });
  expect(broken.status).toBe(400);
  expect((await write(`${base}/%20rad/event-explanations`, BODY)).status).toBe(404);
  expect(statements).toHaveLength(0);
});

it("does not answer 201 when the stored row is not the explanation sent", async () => {
  const { url } = await serve([row({ text: "Drugi tekst." })]);
  expect((await write(url, BODY)).status).toBe(503);
});
