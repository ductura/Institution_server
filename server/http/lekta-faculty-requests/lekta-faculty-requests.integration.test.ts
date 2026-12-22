// SRV-LEKTA-ZAHTJEV-USTANOVE: the two waiting-list routes on a real server with the real
// pipeline, over a fake transaction. Who may is the database's (352-lekta-faculty-request.sql);
// here: what reaches it, what is refused before it and how its answers map. Invented values.
import { afterEach, expect, it, vi } from "vitest";

import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createLektaFacultyRequestRoutesFor } from "./index.ts";

const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ORIGIN = "https://ductura.example.invalid";
const WRITE = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const GROUP = {
  facultyName: "Izmišljeni fakultet",
  studyName: null,
  requestCount: 2,
  firstRequestedOn: "2026-12-11",
  lastRequestedOn: "2026-12-12",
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
    routes: createLektaFacultyRequestRoutesFor({ withActor }),
  });
  const root = `http://127.0.0.1:${running.port}/api/v1`;
  const post = (body: string, headers: Record<string, string> = WRITE) =>
    fetch(`${root}/lekta/faculty-requests`, { method: "POST", headers, body });
  const list = (headers: Record<string, string> = { cookie: COOKIE }) =>
    fetch(`${root}/app-admin/lekta-faculty-requests`, { headers });
  // The sends only; a successful send also records the session's activity.
  const sends = () =>
    query.mock.calls.filter(([sql]) => sql.includes("submit_lekta_faculty_request"));
  return { post, list, query, sends };
}

it("sends a request through the function and answers 204 without a body", async () => {
  const { post, query, sends } = await serve([{}]);
  const sent = await post(
    JSON.stringify({ facultyName: "Izmišljeni fakultet", studyName: "Studij" }),
  );
  expect(sent.status).toBe(204);
  expect(await sent.text()).toBe("");
  expect(query).toHaveBeenCalledWith(
    "SELECT institution.submit_lekta_faculty_request($1::text, $2::text)",
    ["Izmišljeni fakultet", "Studij"],
  );
  expect((await post(JSON.stringify({ facultyName: "Fakultet {A} \\ ~ and" }))).status).toBe(204);
  expect(sends()[1]?.[1]).toEqual(["Fakultet {A} \\ ~ and", null]);
});

it.each([
  [
    "an unknown field, an e-mail address in its own field",
    { facultyName: "F", email: "a@b.invalid" },
  ],
  ["no faculty", { studyName: "S" }],
  ["an empty faculty", { facultyName: "" }],
  ["a faculty of only white space", { facultyName: "   " }],
  ["a faculty above 160 characters", { facultyName: "a".repeat(161) }],
  ["an e-mail address as the faculty", { facultyName: "ime@fakultet.example.invalid" }],
  ["a line feed", { facultyName: "Fakultet\nA" }],
  ["a bidirectional formatting character", { facultyName: "Fakultet‮A" }],
  ["an empty study", { facultyName: "F", studyName: "" }],
  ["a study as a number", { facultyName: "F", studyName: 7 }],
])("refuses %s with 422 before the database", async (_name, body) => {
  const { post, query } = await serve([{}]);
  const refused = await post(JSON.stringify(body));
  expect(refused.status).toBe(422);
  expect(((await refused.json()) as { code: string }).code).toBe("invalid_input");
  expect(query).not.toHaveBeenCalled();
});

it("keeps names of exactly 160 characters", async () => {
  const { post, sends } = await serve([{}]);
  expect(
    (await post(JSON.stringify({ facultyName: "ž".repeat(160), studyName: "😀".repeat(160) })))
      .status,
  ).toBe(204);
  expect(sends()).toHaveLength(1);
});

it.each([
  ["ZD401", 401, "unauthorized"],
  ["ZD422", 422, "invalid_input"],
  ["ZD429", 429, "too_many_attempts"],
])("maps %s of the send to %i %s", async (code, status, error) => {
  const { post } = await serve(failure(code));
  const answer = await post(JSON.stringify({ facultyName: "F" }));
  expect(answer.status).toBe(status);
  expect(((await answer.json()) as { code: string }).code).toBe(error);
});

it("refuses a send without a session, without JSON or from another site before the database", async () => {
  const { post, query } = await serve([{}]);
  expect((await post("{}", { origin: ORIGIN, "content-type": "application/json" })).status).toBe(
    401,
  );
  expect((await post("{}", { ...WRITE, "content-type": "text/plain" })).status).toBe(415);
  expect((await post("{", WRITE)).status).toBe(400);
  expect(
    (await post('{"facultyName":"F"}', { ...WRITE, origin: "https://drugi.example.invalid" }))
      .status,
  ).toBe(403);
  expect(query).not.toHaveBeenCalled();
});

it("a database failure of the send is 503 without details", async () => {
  const { post } = await serve(new Error("connection refused at 10.0.0.1"));
  const answer = await post(JSON.stringify({ facultyName: "F" }));
  expect(answer.status).toBe(503);
  expect(await answer.text()).not.toContain("10.0.0.1");
});

it("lists the groups for the application administrator", async () => {
  const { list } = await serve([GROUP, { ...GROUP, studyName: "Studij", requestCount: 1 }]);
  const read = await list();
  expect(read.status).toBe(200);
  expect(read.headers.get("cache-control")).toBe("no-store");
  expect(await read.json()).toEqual({
    requests: [GROUP, { ...GROUP, studyName: "Studij", requestCount: 1 }],
  });
});

it.each([
  ["ZD401", 401, "unauthorized"],
  ["ZD403", 403, "forbidden"],
])("maps %s of the list to %i %s", async (code, status, error) => {
  const { list } = await serve(failure(code));
  const answer = await list();
  expect(answer.status).toBe(status);
  expect(((await answer.json()) as { code: string }).code).toBe(error);
});

it("refuses a list without a session or from another site before the database", async () => {
  const { list, query } = await serve([GROUP]);
  expect((await list({})).status).toBe(401);
  expect((await list({ cookie: COOKIE, "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect(query).not.toHaveBeenCalled();
});

it("a row of another shape or a database failure of the list is 503", async () => {
  expect((await (await serve([{ ...GROUP, requestCount: 0 }])).list()).status).toBe(503);
  await running?.close();
  running = undefined;
  expect((await (await serve(new Error("down"))).list()).status).toBe(503);
});

it("passes the request key in lower case; one that is not a key is 422 (ARH-S9b)", async () => {
  const KEY = "0F0F0F0F-0000-4000-8000-0000000000AB";
  const { post, sends } = await serve([{}]);
  const sent = await post(JSON.stringify({ facultyName: "F", requestKey: KEY }));
  expect(sent.status).toBe(204);
  expect(sends()).toEqual([
    [
      "SELECT institution.submit_lekta_faculty_request_with_key($1::uuid, $2::text, $3::text)",
      [KEY.toLowerCase(), "F", null],
    ],
  ]);
  const refused = await post(JSON.stringify({ facultyName: "F", requestKey: "nije-uuid" }));
  expect(refused.status).toBe(422);
  expect(sends()).toHaveLength(1);
});
