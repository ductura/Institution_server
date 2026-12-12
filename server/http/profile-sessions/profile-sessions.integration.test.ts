// POST-SRV-MOJE-SESIJE over real HTTP with the real pipeline and router; the
// database is a fake that answers by the function a statement calls, and the
// action record is the real check over a fake store. All ids are invented.
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { ActorTransaction, WithActor } from "../../database/index.ts";
import { createActionRecorder } from "../../log/index.ts";
import { deviceLabel } from "../../session/index.ts";

import { createDatabases, createLayers, startServer, type Running } from "../index.ts";
import { createProfileSessionsRoutesFor } from "./index.ts";

const ORIGIN = "https://ductura.example.invalid";
const BASE = "/api/v1/profile/sessions";
const TOKEN = "T".repeat(43);
const COOKIE = `__Host-ductus_session=${TOKEN}`;
const ME = "acc00000-0000-4000-8000-0000000000aa";
const CURRENT = "5e550000-0000-4000-8000-000000000001";
const OTHER = "5e550000-0000-4000-8000-000000000002";
const THIRD = "5e550000-0000-4000-8000-000000000003";
const ISSUED = new Date("2026-12-12T08:00:00.000Z");
const SEEN = new Date("2026-12-12T09:30:00.000Z");
const CHROME_WINDOWS =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

type Statement = { text: string; values: unknown[] | undefined };
const statements: Statement[] = [];
const answer = vi.fn<(text: string, values: unknown[] | undefined) => unknown>();
const withActor: WithActor = (token, run) => {
  expect(token).toBe(TOKEN);
  return run({
    query: async (text: string, values?: unknown[]) => {
      statements.push({ text, values });
      const result = answer(text, values);
      if (result instanceof Error) throw result;
      return { rows: result } as never;
    },
  } as ActorTransaction);
};
const appended: unknown[] = [];
const record = createActionRecorder({ store: { append: (row) => appended.push(row) } });
let server: Running;

const coded = (code: string) => Object.assign(new Error(code), { code });
const row = (
  sessionId: string,
  current: boolean,
  browser: string | null = null,
  platform = browser && "windows",
) => ({
  sessionId,
  issuedAt: ISSUED,
  lastSeenAt: SEEN,
  browser,
  platform,
  current,
});
const ACTOR = [{ userId: ME, sessionId: CURRENT, role: "student" }];

/** The database function behind each key of an answer. */
const FUNCTIONS: Record<string, string> = {
  note: "note_my_session_device",
  list: "my_sessions",
  actor: "my_session_actor",
  close: "close_my_session",
  closeOthers: "close_my_other_sessions",
  // KONZ-UREDJAJ-TRAJNI-SRV: the label of the calling session for the record.
  label: "session_device_label",
};

/** Answers by the function each statement calls; `over` replaces some answers. */
function database(over: Partial<Record<string, unknown>> = {}) {
  const answers: Record<string, unknown> = {
    note: [{ noted: true }],
    list: [row(CURRENT, true, "chrome"), row(OTHER, false)],
    actor: ACTOR,
    close: [{}],
    closeOthers: [{ sessionId: OTHER }, { sessionId: THIRD }],
    label: [{ label: null }],
    ...over,
  };
  answer.mockImplementation((text) => {
    const fn = Object.keys(answers).find((key) => text.includes(`app.${FUNCTIONS[key]}(`));
    if (fn === undefined) throw new Error(`unexpected statement ${text}`);
    return answers[fn];
  });
}

beforeAll(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  server = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createProfileSessionsRoutesFor({ withActor }, { record }),
  });
});
afterAll(async () => {
  await server.close();
  vi.restoreAllMocks();
});
beforeEach(() => {
  statements.length = 0;
  appended.length = 0;
  answer.mockReset();
  database();
});

const url = (path = "") => `http://127.0.0.1:${server.port}${BASE}${path}`;
const get = (headers: Record<string, string> = { cookie: COOKIE }, path = "") =>
  fetch(url(path), { headers });
const post = (path: string, headers: Record<string, string> = {}, body?: string) =>
  fetch(url(path), {
    method: "POST",
    headers: { cookie: COOKIE, origin: ORIGIN, "sec-fetch-site": "same-origin", ...headers },
    ...(body === undefined ? {} : { body }),
  });
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

it("lists the own sessions, the calling one first, and notes its device from the User-Agent", async () => {
  const response = await get({ cookie: COOKIE, "user-agent": CHROME_WINDOWS });
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({
    sessions: [
      {
        sessionId: CURRENT,
        issuedAt: ISSUED.toISOString(),
        lastSeenAt: SEEN.toISOString(),
        browser: "chrome",
        platform: "windows",
        current: true,
      },
      {
        sessionId: OTHER,
        issuedAt: ISSUED.toISOString(),
        lastSeenAt: SEEN.toISOString(),
        browser: "unknown",
        platform: "unknown",
        current: false,
      },
    ],
  });
  expect(statements[0]).toEqual({
    text: expect.stringContaining("app.note_my_session_device("),
    values: ["chrome", "windows"],
  });
  // The User-Agent itself never goes to the database.
  expect(JSON.stringify(statements)).not.toContain("Mozilla");
});

it("notes nothing without a User-Agent", async () => {
  expect((await get({ cookie: COOKIE, "user-agent": "" })).status).toBe(200);
  expect(statements.map((s) => s.text).join()).not.toContain("note_my_session_device");
});

it("refuses a read without a session, cross-site, with a query, and answers 503 outside the contract", async () => {
  expect((await get({})).status).toBe(401);
  expect((await get({ cookie: COOKIE, "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect((await get({ cookie: COOKIE }, "?all=1")).status).toBe(422);
  expect(statements).toEqual([]);
  database({ list: coded("ZD401") });
  expect((await get()).status).toBe(401);
  database({ list: coded("57014") });
  expect((await get()).status).toBe(503);
  // No calling session among the rows, two of them, or a code off the list.
  for (const rows of [
    [row(OTHER, false)],
    [row(CURRENT, true), row(OTHER, true)],
    [row(OTHER, false), row(CURRENT, true)],
    [row(CURRENT, true, "netscape")],
    [{ ...row(CURRENT, true), sessionId: "not-a-uuid" }],
  ]) {
    database({ list: rows });
    expect((await get()).status).toBe(503);
  }
});

it("closes one other session as 204 and records it once, after the answer", async () => {
  const response = await post(`/${OTHER}/close`);
  expect(response.status).toBe(204);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const own = statements.filter((s) => !s.text.includes("session_device_label"));
  expect(own.map((s) => s.text.match(/app\.\w+/u)?.[0])).toEqual([
    "app.my_session_actor",
    "app.close_my_session",
  ]);
  expect(own[1]!.values).toEqual([OTHER]);
  await flush();
  expect(appended).toEqual([
    {
      actorKind: "account",
      actorId: ME,
      actorRole: "student",
      systemJob: null,
      action: "session_revoked",
      subjectKind: "session",
      subjectId: OTHER,
      requestId: expect.stringMatching(/^[0-9a-f-]{36}$/u),
      sessionId: CURRENT,
      deviceLabel: deviceLabel(TOKEN),
    },
  ]);
});

it("maps the database's refusals of a close and records none", async () => {
  database({ close: coded("ZD404") });
  expect((await post(`/${OTHER}/close`)).status).toBe(404);
  database({ close: coded("ZD409") });
  expect((await post(`/${CURRENT}/close`)).status).toBe(409);
  database({ actor: coded("ZD401") });
  expect((await post(`/${OTHER}/close`)).status).toBe(401);
  database({ close: coded("40P01") });
  expect((await post(`/${OTHER}/close`)).status).toBe(503);
  // A malformed actor rolls the close back: it is never sent.
  database({ actor: [{ userId: ME, sessionId: CURRENT, role: "operator" }] });
  statements.length = 0;
  expect((await post(`/${OTHER}/close`)).status).toBe(503);
  expect(statements.map((s) => s.text).join()).not.toContain("close_my_session");
  await flush();
  expect(appended).toEqual([]);
});

it("refuses a close without a session, with a body, or for a malformed id, unasked", async () => {
  expect((await post(`/${OTHER}/close`, { cookie: "" })).status).toBe(401);
  expect((await post(`/${OTHER}/close`, { "content-type": "application/json" }, "{}")).status).toBe(
    413,
  );
  expect((await post("/NOT-A-UUID/close")).status).toBe(404);
  expect((await post(`/${OTHER.toUpperCase()}/close`)).status).toBe(404);
  expect(statements).toEqual([]);
  // The origin layer refuses a cross-site close before the route.
  expect((await post(`/${OTHER}/close`, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect(statements).toEqual([]);
});

it("closes every other session and records one per closed session", async () => {
  const response = await post("/close-others");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ closed: 2 });
  await flush();
  expect(appended.map((r) => (r as { subjectId: string }).subjectId)).toEqual([OTHER, THIRD]);
  database({ closeOthers: [] });
  const none = await post("/close-others");
  expect(await none.json()).toEqual({ closed: 0 });
  database({ closeOthers: coded("ZD401") });
  expect((await post("/close-others")).status).toBe(401);
  database({ closeOthers: [{ sessionId: 42 }] });
  expect((await post("/close-others")).status).toBe(503);
  expect((await post("/close-others", { cookie: "" })).status).toBe(401);
});

it("an account with no role of the record's list closes, but leaves no record", async () => {
  database({ actor: [{ userId: ME, sessionId: CURRENT, role: null }] });
  expect((await post(`/${OTHER}/close`)).status).toBe(204);
  expect((await post("/close-others")).status).toBe(200);
  await flush();
  expect(appended).toEqual([]);
});
