// POST-SRV-PREDLOSCI-KOMENTARA: the four feedback snippet routes on a real server with the real
// pipeline, over a fake transaction. Who may is the database's (351-feedback-snippet.sql);
// here: what reaches it, what is refused before it and how its answers map. Invented values.
import { afterEach, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createFeedbackSnippetRoutesFor } from "./index.ts";

const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ORIGIN = "https://ductura.example.invalid";
const ID = "6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a4b";
const COURSE = "00000000-0000-4000-8000-0000000000c1";
const WRITE = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const AT = new Date("2026-12-12T09:00:00.000Z");
const ROW = {
  id: ID,
  body: "Dobra struktura rada.",
  sharedCourseId: null,
  mine: true,
  createdAt: AT,
  updatedAt: AT,
};
const SNIPPET = {
  id: ID,
  text: "Dobra struktura rada.",
  sharedCourseId: null,
  mine: true,
  createdAt: "2026-12-12T09:00:00.000Z",
  updatedAt: "2026-12-12T09:00:00.000Z",
};

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

const failure = (code: string) => Object.assign(new Error(code), { code });

async function serve(answer: object[] | Error) {
  const query = vi.fn(async (sql: string, values?: readonly unknown[]) => {
    void sql;
    void values;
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
    routes: createFeedbackSnippetRoutesFor({ withActor }),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1/teacher/feedback-snippets`;
  const send = (
    method: string,
    path = "",
    body?: string,
    headers: Record<string, string> = WRITE,
  ) => fetch(`${base}${path}`, { method, headers, ...(body === undefined ? {} : { body }) });
  return { send, query };
}

it("lists, adds, changes and removes through the functions", async () => {
  const listed = await serve([ROW, { ...ROW, mine: false, sharedCourseId: COURSE }]);
  const read = await listed.send("GET", "", undefined, { cookie: COOKIE });
  expect(read.status).toBe(200);
  expect(read.headers.get("cache-control")).toBe("no-store");
  expect(await read.json()).toEqual({
    snippets: [SNIPPET, { ...SNIPPET, mine: false, sharedCourseId: COURSE }],
  });
  await running?.close();

  const one = await serve([ROW]);
  const added = await one.send("POST", "", JSON.stringify({ text: "Dobra struktura rada." }));
  expect(added.status).toBe(201);
  expect(await added.json()).toEqual(SNIPPET);
  expect(one.query).toHaveBeenCalledWith(expect.stringContaining("create_feedback_snippet"), [
    "Dobra struktura rada.",
    null,
  ]);
  const changed = await one.send(
    "PUT",
    `/${ID.toUpperCase()}`,
    JSON.stringify({ text: "Dobra struktura rada.", sharedCourseId: COURSE }),
  );
  expect(changed.status).toBe(200);
  expect(one.query).toHaveBeenCalledWith(expect.stringContaining("update_feedback_snippet"), [
    ID,
    "Dobra struktura rada.",
    COURSE,
  ]);
  const removed = await one.send("DELETE", `/${ID}`, undefined, {
    cookie: COOKIE,
    origin: ORIGIN,
  });
  expect(removed.status).toBe(204);
  expect(await removed.text()).toBe("");
  expect(one.query).toHaveBeenCalledWith(expect.stringContaining("delete_feedback_snippet"), [ID]);
});

it("keeps a text of exactly 2000 characters, a line feed and a tab", async () => {
  const { send, query } = await serve([ROW]);
  const text = `${"ž".repeat(1998)}\n\t`;
  expect((await send("POST", "", JSON.stringify({ text }))).status).toBe(201);
  expect(query).toHaveBeenCalledWith(expect.any(String), [text, null]);
  expect((await send("POST", "", JSON.stringify({ text: "😀".repeat(2000) }))).status).toBe(201);
});

it("refuses a body outside the contract before the database", async () => {
  const { send, query } = await serve([ROW]);
  for (const body of [
    { text: "" },
    { text: " \n\t " },
    { text: "a".repeat(2001) },
    { text: "😀".repeat(2001) },
    { text: "Tekst\u0007" },
    { text: "Red\r\nred" },
    { text: "Tekst.", sharedCourseId: "K1" },
    { text: "Tekst.", studentId: ID },
    { sharedCourseId: COURSE },
    "Tekst.",
  ]) {
    const post = await send("POST", "", JSON.stringify(body));
    expect(post.status, JSON.stringify(body).slice(0, 40)).toBe(422);
    const put = await send("PUT", `/${ID}`, JSON.stringify(body));
    expect(put.status).toBe(422);
  }
  expect((await send("POST", "", "{")).status).toBe(400);
  expect((await send("POST", "", "{}", { ...WRITE, "content-type": "text/plain" })).status).toBe(
    415,
  );
  expect(query).not.toHaveBeenCalled();
});

it("answers a malformed id with 404 before the database", async () => {
  const { send, query } = await serve([ROW]);
  for (const id of ["nije-uuid", "6f1d2c3a-4b5e-4f60-8a7b-9c0d1e2f3a4", `${ID}0`]) {
    expect((await send("PUT", `/${id}`, JSON.stringify({ text: "Tekst." }))).status).toBe(404);
    expect(
      (await send("DELETE", `/${id}`, undefined, { cookie: COOKIE, origin: ORIGIN })).status,
    ).toBe(404);
  }
  expect(query).not.toHaveBeenCalled();
});

it("maps the database's refusals", async () => {
  const body = JSON.stringify({ text: "Tekst." });
  const del = { cookie: COOKIE, origin: ORIGIN };
  const cases: [
    string,
    string,
    string | undefined,
    Record<string, string>,
    string,
    number,
    string,
  ][] = [
    ["GET", "", undefined, { cookie: COOKIE }, "ZD401", 401, "unauthorized"],
    ["GET", "", undefined, { cookie: COOKIE }, "ZD403", 403, "forbidden"],
    ["POST", "", body, WRITE, "ZD403", 403, "forbidden"],
    ["POST", "", body, WRITE, "ZD409", 409, "conflict"],
    ["POST", "", body, WRITE, "ZD422", 422, "invalid_input"],
    ["PUT", `/${ID}`, body, WRITE, "ZD403", 404, "not_found"],
    ["PUT", `/${ID}`, body, WRITE, "ZD422", 422, "invalid_input"],
    ["DELETE", `/${ID}`, undefined, del, "ZD403", 404, "not_found"],
    ["DELETE", `/${ID}`, undefined, del, "ZD401", 401, "unauthorized"],
    ["GET", "", undefined, { cookie: COOKIE }, "57014", 503, "unavailable"],
    ["DELETE", `/${ID}`, undefined, del, "57014", 503, "unavailable"],
  ];
  for (const [method, path, sent, headers, code, status, problem] of cases) {
    const { send } = await serve(failure(code));
    const answer = await send(method, path, sent, headers);
    expect(answer.status, `${method} ${code}`).toBe(status);
    expect(((await answer.json()) as { code: string }).code).toBe(problem);
    await running?.close();
    running = undefined;
  }
});

it("refuses no session with 401 and a cross-site read with 403, before the database", async () => {
  const { send, query } = await serve([ROW]);
  expect((await send("GET", "", undefined, {})).status).toBe(401);
  expect(
    (await send("GET", "", undefined, { cookie: COOKIE, "sec-fetch-site": "cross-site" })).status,
  ).toBe(403);
  const { cookie, ...noCookie } = WRITE;
  void cookie;
  expect((await send("POST", "", JSON.stringify({ text: "Tekst." }), noCookie)).status).toBe(401);
  expect((await send("DELETE", `/${ID}`, undefined, { origin: ORIGIN })).status).toBe(401);
  expect(query).not.toHaveBeenCalled();
});

it("answers 503 for a row of another shape", async () => {
  const { send } = await serve([{ ...ROW, mine: "yes" }]);
  expect((await send("GET", "", undefined, { cookie: COOKIE })).status).toBe(503);
  expect((await send("POST", "", JSON.stringify({ text: "Tekst." }))).status).toBe(503);
});
