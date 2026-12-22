// SRV-PREDANO-1: the HTTP edge of the mentor's private notes beside a
// paragraph, over a stand-in database. The RPCs decide who may; here only the
// edge is checked: the session, the path, the body, the mapping of a refusal
// to one 404 and the shape of the answer. Every id and text is invented.
import { afterEach, expect, it, vi } from "vitest";

import { ROUTES, teacherPrivateNotesGet, teacherPrivateNotesPut } from "../../contracts/index.ts";
import type { WithActor } from "../../database/index.ts";
import { createDatabases, createLayers, startServer, type Running } from "../index.ts";

import { createTeacherPrivateNotesRoutesFor } from "./index.ts";
import { withRefs } from "../../../test-support/work-ref/index.ts";

const ORIGIN = "https://ductura.example.invalid";
const TOKEN = "E".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const DOCUMENT = "izmisljeni-rad-0001";
const HEADERS = { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" };
const PARAGRAPH = "3f2b77f9-75eb-4a08-82e7-9dead1f54043";
const OTHER = "8c41d0e2-5b7a-4f19-9a3e-1d2c3b4a5f60";
const AT = new Date("2026-12-13T08:15:00.250Z");

let running: Running | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Query = (sql: string, values?: readonly unknown[]) => Promise<object[]>;

async function fixture(query: Query) {
  const spy = vi.fn(query);
  const withActor: WithActor = async (token, run) => {
    expect(token).toBe(TOKEN);
    return run({
      async query<Row>(sql: string, values?: readonly unknown[]) {
        // The session's activity after a save (recordActivity) is not the notes' business.
        if (sql.includes("touch_current_session")) return { rows: [] as Row[], rowCount: 0 };
        const rows = await spy(sql, values);
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  };
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createTeacherPrivateNotesRoutesFor({ withActor: withRefs(withActor) }),
  });
  const url = `http://127.0.0.1:${running.port}/api/v1/teacher/works/${DOCUMENT}/private-notes`;
  return { url, spy, base: `http://127.0.0.1:${running.port}` };
}

const put = (url: string, body: unknown, headers: Record<string, string> = HEADERS) =>
  fetch(url, { method: "PUT", headers, body: JSON.stringify(body) });
const refusal = (code: string) => Object.assign(new Error("refused"), { code });
const note = (paragraphId: string, body: string | null, updatedAt: Date | null) => ({
  paragraphId,
  body,
  updatedAt,
});

it("lists the caller's notes and sets, replaces and clears one", async () => {
  const stored = new Map<string, string>();
  const { url, spy } = await fixture(async (sql, values) => {
    if (sql.includes("list_private_notes(")) {
      return [...stored].map(([id, text]) => note(id, text, AT));
    }
    const [, paragraphId, text] = values as [string, string, string | null];
    if (text === null) {
      stored.delete(paragraphId);
      return [note(paragraphId, null, null)];
    }
    stored.set(paragraphId, text);
    return [note(paragraphId, text, AT)];
  });

  const empty = await fetch(url, { headers: { cookie: COOKIE } });
  expect(empty.status).toBe(200);
  expect(empty.headers.get("cache-control")).toBe("no-store");
  expect(await empty.json()).toEqual({ notes: [] });

  const saved = await put(url, { paragraphId: PARAGRAPH, text: "Bilješka uz odlomak." });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toEqual({
    paragraphId: PARAGRAPH,
    text: "Bilješka uz odlomak.",
    updatedAt: "2026-12-13T08:15:00.250Z",
  });
  expect(spy).toHaveBeenLastCalledWith(
    expect.stringContaining("save_private_note($1, $2::uuid, $3)"),
    [DOCUMENT, PARAGRAPH, "Bilješka uz odlomak."],
  );
  await put(url, { paragraphId: PARAGRAPH, text: "Druga bilješka.\nU dva retka." });
  await put(url, { paragraphId: OTHER, text: "Pitanje za obranu." });

  const listed = await fetch(url, { headers: { cookie: COOKIE } });
  expect(await listed.json()).toEqual({
    notes: [
      {
        paragraphId: PARAGRAPH,
        text: "Druga bilješka.\nU dva retka.",
        updatedAt: AT.toISOString(),
      },
      { paragraphId: OTHER, text: "Pitanje za obranu.", updatedAt: AT.toISOString() },
    ],
  });

  const cleared = await put(url, { paragraphId: PARAGRAPH, text: null });
  expect(cleared.status).toBe(200);
  expect(await cleared.json()).toEqual({ paragraphId: PARAGRAPH, text: null, updatedAt: null });
  expect([...stored.keys()]).toEqual([OTHER]);
});

it("answers the same 404 for a refused relation, an unknown work and a malformed id", async () => {
  const { url, spy, base } = await fixture(async () => {
    throw refusal("ZD403");
  });
  expect((await fetch(url, { headers: { cookie: COOKIE } })).status).toBe(404);
  const refused = await put(url, { paragraphId: PARAGRAPH, text: "Provjeriti navod." });
  expect(refused.status).toBe(404);
  expect(((await refused.json()) as { code: string }).code).toBe("not_found");
  const calls = spy.mock.calls.length;
  // A path that is not a work id never reaches the database.
  const malformed = `${base}/api/v1/teacher/works/%20razmak/private-notes`;
  expect((await fetch(malformed, { headers: { cookie: COOKIE } })).status).toBe(404);
  expect((await put(malformed, { paragraphId: PARAGRAPH, text: "Provjeriti navod." })).status).toBe(
    404,
  );
  expect(spy.mock.calls.length).toBe(calls);
});

it("answers 401 without a session and maps the other refusals", async () => {
  const codes = ["ZD401", "ZD422", "XX000"];
  const { url } = await fixture(async () => {
    throw refusal(codes.shift()!);
  });
  expect((await fetch(url)).status).toBe(401);
  const anonymous = { origin: ORIGIN, "content-type": "application/json" };
  expect((await put(url, { paragraphId: PARAGRAPH, text: "x" }, anonymous)).status).toBe(401);
  expect((await fetch(url, { headers: { cookie: COOKIE } })).status).toBe(401);
  expect((await put(url, { paragraphId: PARAGRAPH, text: "Pun popis." })).status).toBe(422);
  expect((await fetch(url, { headers: { cookie: COOKIE } })).status).toBe(503);
});

it("refuses a malformed body before the database", async () => {
  const { url, spy } = await fixture(async () => {
    throw new Error("must not be called");
  });
  const invalid = [
    { paragraphId: PARAGRAPH },
    { paragraphId: PARAGRAPH, text: "x", authorId: "7e000000-0000-4000-8000-000000000001" },
    { paragraphId: "00000000-0000-0000-0000-000000000000", text: "x" },
    { paragraphId: PARAGRAPH.toUpperCase(), text: "x" },
    { paragraphId: "odlomak-1", text: "x" },
    { paragraphId: PARAGRAPH, text: "" },
    { paragraphId: PARAGRAPH, text: "   \n\t" },
    { paragraphId: PARAGRAPH, text: "x".repeat(2001) },
    { paragraphId: PARAGRAPH, text: "skrivena‮rijec" },
    { paragraphId: PARAGRAPH, text: "nevidljivo\u0007zvono" },
    { paragraphId: PARAGRAPH, text: "Café" },
    { paragraphId: PARAGRAPH, text: 7 },
    [],
    null,
  ];
  for (const body of invalid) {
    const answer = await put(url, body);
    expect(answer.status, JSON.stringify(body)).toBe(422);
  }
  const wrongType = await put(
    url,
    { paragraphId: PARAGRAPH, text: "x" },
    {
      ...HEADERS,
      "content-type": "text/plain",
    },
  );
  expect(wrongType.status).toBe(415);
  const broken = await fetch(url, { method: "PUT", headers: HEADERS, body: '{"paragraphId":' });
  expect(broken.status).toBe(400);
  const noOrigin = { cookie: COOKIE, "content-type": "application/json" };
  expect((await put(url, { paragraphId: PARAGRAPH, text: "x" }, noOrigin)).status).toBe(403);
  expect(spy).not.toHaveBeenCalled();
});

it("answers 503 for a row of an unexpected shape", async () => {
  const answers: object[][] = [
    [note("nije-uuid", "Provjeriti navod.", AT)],
    [note(PARAGRAPH, "Provjeriti navod.", AT), note(PARAGRAPH, "Dvaput.", AT)],
    [note(PARAGRAPH, 7 as unknown as string, AT)],
    [note(OTHER, "Provjeriti navod.", AT)],
    [],
  ];
  const { url } = await fixture(async () => answers.shift()!);
  expect((await fetch(url, { headers: { cookie: COOKIE } })).status).toBe(503);
  expect((await fetch(url, { headers: { cookie: COOKIE } })).status).toBe(503);
  expect((await fetch(url, { headers: { cookie: COOKIE } })).status).toBe(503);
  // A save that answers another paragraph, or no row, is not the save asked for.
  expect((await put(url, { paragraphId: PARAGRAPH, text: "Provjeriti navod." })).status).toBe(503);
  expect((await put(url, { paragraphId: PARAGRAPH, text: "Provjeriti navod." })).status).toBe(503);
});

it("mounts both operations of the contract, then the text notes of SRV-PREDANO-5", () => {
  const routes = createTeacherPrivateNotesRoutesFor({
    withActor: () => Promise.reject(new Error("unused")),
  });
  expect(routes.map((route) => route.contract.id)).toEqual([
    teacherPrivateNotesGet.id,
    teacherPrivateNotesPut.id,
    "teacher.text-notes.get",
    "teacher.text-notes.post",
    "teacher.text-note.patch",
    "teacher.text-note.delete",
    "student.text-notes.get",
  ]);
});

it("keeps the private notes on the two teacher routes alone", () => {
  // No other route names the notes: the student, a summary or an export never carry them.
  const named = ROUTES.filter((route) =>
    /private-notes|PrivateNote/u.test(`${route.path} ${route.id}`),
  );
  expect(named.map((route) => [route.id, route.access])).toEqual([
    [teacherPrivateNotesGet.id, "course_teacher"],
    [teacherPrivateNotesPut.id, "course_teacher"],
  ]);
});
