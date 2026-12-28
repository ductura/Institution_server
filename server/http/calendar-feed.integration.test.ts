// STU-KALENDAR-VEZA: the HTTP edge of the student's calendar link over a fake
// database. Who sees which deadlines is the database's
// (db/main/tests/343-student-calendar-feed.sql); here: what reaches the database
// (only the hash of the secret, never the secret; no session for the feed), what
// is refused before it, and how outcomes map to answers. Invented data only.
import { createHash } from "node:crypto";

import { afterEach, describe, expect, it } from "vitest";

import { messagesHr } from "../../locales/index.ts";

import type { WithActor } from "../database/index.ts";

import { createCalendarFeedRoutesFor } from "./calendar-feed.ts";
import { createDatabases, createLayers, startServer, type Running } from "./index.ts";

const SESSION = "S".repeat(43);
const COOKIE = `__Host-ductus_session=${SESSION}`;
const ORIGIN = "https://ductura.example.invalid";
const SECRET = "izmisljenaTajnaKalendara_000000000000000000";
const CREATED = new Date("2026-12-11T09:00:00.000Z");
const EVENT = {
  assignmentId: "3b7e2f4a-9c1d-4e8b-a5f6-0d2c4b6a8e91",
  courseName: "Demo kolegij",
  title: "Demo esej",
  dueAt: "2026-12-18T22:59:00+00:00",
};
const sha = (value: string) => createHash("sha256").update(value, "utf8").digest();

let running: Running | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
});

type Call = { token: string | null | undefined; sql: string; values: readonly unknown[] };
type Answer = (sql: string, values: readonly unknown[]) => object[] | Error;
const failure = (code: string) => Object.assign(new Error(code), { code });

async function serve(answer: Answer) {
  const calls: Call[] = [];
  const withActor: WithActor = (token, run) =>
    run({
      async query<Row>(sql: string, values: readonly unknown[] = []) {
        calls.push({ token, sql, values });
        const rows = answer(sql, values);
        if (rows instanceof Error) throw rows;
        return { rows: rows as Row[], rowCount: rows.length };
      },
    });
  running = await startServer({
    host: "127.0.0.1",
    port: 0,
    databases: createDatabases(),
    layers: createLayers({ expectedOrigin: ORIGIN }),
    routes: createCalendarFeedRoutesFor({ withActor }),
  });
  const base = `http://127.0.0.1:${running.port}/api/v1`;
  const send = (path: string, init: RequestInit = {}) => fetch(`${base}${path}`, init);
  const student = (method: string, headers: Record<string, string> = {}, path = "") =>
    send(`/student/calendar-feed${path}`, {
      method,
      headers: { cookie: COOKIE, ...(method === "GET" ? {} : { origin: ORIGIN }), ...headers },
    });
  return { calls, send, student };
}

describe("student.calendar-feed.get", () => {
  it("answers no link, then a live one, with the session token", async () => {
    let rows: object[] = [];
    const { calls, student } = await serve(() => rows);
    const none = await student("GET");
    expect(none.status).toBe(200);
    expect(await none.json()).toEqual({ active: false, createdAt: null });
    rows = [{ createdAt: CREATED }];
    const live = await student("GET", { "sec-fetch-site": "same-origin" });
    expect(await live.json()).toEqual({ active: true, createdAt: "2026-12-11T09:00:00.000Z" });
    expect(calls.map((c) => c.token)).toEqual([SESSION, SESSION]);
  });

  it("refuses without a session, cross-site and with a query, before the database", async () => {
    const { calls, send, student } = await serve(() => []);
    expect((await send("/student/calendar-feed")).status).toBe(401);
    expect((await student("GET", { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await student("GET", {}, "?x=1")).status).toBe(422);
    expect(calls).toHaveLength(0);
  });

  it("maps an ended session to 401 and a failure to 503", async () => {
    expect((await (await serve(() => failure("ZD401"))).student("GET")).status).toBe(401);
    await running?.close();
    expect((await (await serve(() => new Error("x"))).student("GET")).status).toBe(503);
  });
});

describe("student.calendar-feed.post", () => {
  it("shows a new secret once and sends only its SHA-256 to the database", async () => {
    const { calls, student } = await serve(() => [{ createdAt: CREATED }]);
    const answer = await student("POST");
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as { active: boolean; createdAt: string; path: string };
    expect(body.active).toBe(true);
    expect(body.createdAt).toBe("2026-12-11T09:00:00.000Z");
    const token = /^\/api\/v1\/public\/calendar\/([A-Za-z0-9_-]{43})$/u.exec(body.path)?.[1];
    expect(token).toBeDefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.token).toBe(SESSION);
    expect(calls[0]?.sql).toContain("institution.calendar_feed_rotate($1::bytea)");
    expect(calls[0]?.values).toEqual([sha(token ?? "")]);
    expect(JSON.stringify(calls)).not.toContain(token);

    const again = (await (await student("POST")).json()) as { path: string };
    expect(again.path).not.toBe(body.path);
  });

  it("refuses a body, a missing Origin and no session, before the database", async () => {
    const { calls, send, student } = await serve(() => [{ createdAt: CREATED }]);
    const withBody = await send("/student/calendar-feed", {
      method: "POST",
      headers: { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json" },
      body: "{}",
    });
    expect(withBody.status).toBe(413);
    const noOrigin = await send("/student/calendar-feed", {
      method: "POST",
      headers: { cookie: COOKIE },
    });
    expect(noOrigin.status).toBe(403);
    const noSession = await send("/student/calendar-feed", {
      method: "POST",
      headers: { origin: ORIGIN },
    });
    expect(noSession.status).toBe(401);
    expect(calls).toHaveLength(0);
  });
});

describe("student.calendar-feed-courses.post", () => {
  const COURSE = "3b7e2f4a-9c1d-4e8b-a5f6-0d2c4b6a8e91";
  const OTHER = "4c7e2f4a-9c1d-4e8b-a5f6-0d2c4b6a8e92";
  const choose = (
    send: (path: string, init?: RequestInit) => Promise<Response>,
    body: string,
    headers: Record<string, string> = {},
  ) =>
    send("/student/calendar-feed/courses", {
      method: "POST",
      headers: { cookie: COOKIE, origin: ORIGIN, "content-type": "application/json", ...headers },
      body,
    });

  it("shows a new secret once and sends its SHA-256 and the courses in lower case", async () => {
    const { calls, send } = await serve(() => [{ createdAt: CREATED }]);
    const answer = await choose(send, JSON.stringify({ courseIds: [COURSE.toUpperCase(), OTHER] }));
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const body = (await answer.json()) as { active: boolean; createdAt: string; path: string };
    const token = /^\/api\/v1\/public\/calendar\/([A-Za-z0-9_-]{43})$/u.exec(body.path)?.[1];
    expect(token).toBeDefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.token).toBe(SESSION);
    expect(calls[0]?.sql).toContain("institution.calendar_feed_rotate_courses(");
    expect(calls[0]?.values).toEqual([sha(token ?? ""), [COURSE, OTHER]]);
  });

  it("refuses a malformed choice before the database", async () => {
    const { calls, send } = await serve(() => [{ createdAt: CREATED }]);
    for (const courseIds of [
      [],
      [COURSE, COURSE],
      [COURSE, COURSE.toUpperCase()],
      ["kolegij"],
      [null],
      COURSE,
      Array.from({ length: 101 }, (_, n) => COURSE.slice(0, -3) + String(n).padStart(3, "0")),
    ]) {
      expect((await choose(send, JSON.stringify({ courseIds }))).status).toBe(422);
    }
    for (const body of ["{}", "null", JSON.stringify({ courseIds: [COURSE], studentId: OTHER })]) {
      expect((await choose(send, body)).status).toBe(422);
    }
    expect((await choose(send, "{")).status).toBe(400);
    expect((await choose(send, "{}", { "content-type": "text/plain" })).status).toBe(415);
    expect((await choose(send, " ".repeat(8193))).status).toBe(413);
    expect((await choose(send, "{}", { origin: "https://drugo.example.invalid" })).status).toBe(
      403,
    );
    expect((await choose(send, "{}", { cookie: "" })).status).toBe(401);
    expect(calls).toHaveLength(0);
  });

  it("takes a hundred courses", async () => {
    const { send } = await serve(() => [{ createdAt: CREATED }]);
    const courseIds = Array.from(
      { length: 100 },
      (_, n) => COURSE.slice(0, -3) + String(n).padStart(3, "0"),
    );
    expect((await choose(send, JSON.stringify({ courseIds }))).status).toBe(200);
  });

  it("maps the refusals of the database", async () => {
    for (const [code, status] of [
      ["ZD401", 401],
      ["ZD404", 404],
      ["ZD422", 422],
      ["XX000", 503],
    ] as const) {
      const { send } = await serve(() => failure(code));
      const answer = await choose(send, JSON.stringify({ courseIds: [COURSE] }));
      expect(answer.status).toBe(status);
      await running?.close();
      running = undefined;
    }
  });
});

describe("student.calendar-feed.delete", () => {
  it("answers the state after revoking, also when there was no link", async () => {
    for (const revoked of [true, false]) {
      const { calls, student } = await serve(() => [{ revoked }]);
      const answer = await student("DELETE");
      expect(answer.status).toBe(200);
      expect(await answer.json()).toEqual({ active: false, createdAt: null });
      expect(calls[0]?.sql).toContain("institution.calendar_feed_revoke()");
      expect(calls[0]?.token).toBe(SESSION);
      await running?.close();
      running = undefined;
    }
  });
});

describe("public.calendar-feed.get", () => {
  it("answers the calendar of the secret's owner, read with no session even when a cookie is sent", async () => {
    const { calls, send } = await serve(() => [
      {
        feed: {
          events: [
            EVENT,
            { ...EVENT, assignmentId: EVENT.assignmentId.replace("3b", "4c"), courseName: null },
          ],
        },
      },
    ]);
    const answer = await send(`/public/calendar/${SECRET}`, { headers: { cookie: COOKIE } });
    expect(answer.status).toBe(200);
    expect(answer.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(answer.headers.get("cache-control")).toBe("private, no-store");
    expect(answer.headers.get("set-cookie")).toBeNull();
    const text = await answer.text();
    expect(text.startsWith("BEGIN:VCALENDAR\r\n")).toBe(true);
    expect(text).toContain(`X-WR-CALNAME:${messagesHr.calendarFeed.calendarName}\r\n`);
    expect(text).toContain("SUMMARY:Rok: Demo esej\r\n");
    expect(text).toContain("DESCRIPTION:Demo kolegij\r\n");
    expect(text).toContain(`DESCRIPTION:${messagesHr.calendarFeed.mentorship}\r\n`);
    expect(text).toContain("DTSTART:20261218T225900Z\r\n");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.token).toBeNull();
    expect(calls[0]?.sql).toContain("institution.calendar_feed_events($1::bytea)");
    expect(calls[0]?.values).toEqual([sha(SECRET)]);
  });

  it("is the same 404 for an unknown or revoked secret and for a malformed one, unread", async () => {
    const { calls, send } = await serve(() => [{ feed: null }]);
    const unknown = await send(`/public/calendar/${SECRET}`);
    expect(unknown.status).toBe(404);
    for (const bad of ["kratko", `${SECRET}x`, `${SECRET.slice(0, 42)}%3D`]) {
      expect((await send(`/public/calendar/${bad}`)).status).toBe(404);
    }
    expect(calls).toHaveLength(1);
  });

  it("answers an empty calendar for a live link without deadlines", async () => {
    const { send } = await serve(() => [{ feed: { events: [] } }]);
    const answer = await send(`/public/calendar/${SECRET}`);
    expect(answer.status).toBe(200);
    expect(await answer.text()).not.toContain("VEVENT");
  });

  it("is 503 for a feed the port cannot vouch for and for a failure", async () => {
    const { send } = await serve(() => [{ feed: { events: [{ ...EVENT, studentName: "Demo" }] } }]);
    expect((await send(`/public/calendar/${SECRET}`)).status).toBe(503);
    await running?.close();
    const failing = await serve(() => new Error("x"));
    expect((await failing.send(`/public/calendar/${SECRET}`)).status).toBe(503);
  });
});
