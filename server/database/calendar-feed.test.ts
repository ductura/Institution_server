// STU-KALENDAR-VEZA: the port of the calendar link over a fake withActor; invented rows only.
import { describe, expect, it } from "vitest";

import { calendarFeedEventOf, createCalendarFeedStore } from "./calendar-feed.ts";
import type { WithActor } from "./with-actor.ts";

const HASH = new Uint8Array(32).fill(7);
const EVENT = {
  assignmentId: "3b7e2f4a-9c1d-4e8b-a5f6-0d2c4b6a8e91",
  courseName: "Demo kolegij",
  title: "Demo esej",
  dueAt: "2026-12-18T22:59:00+00:00",
};

function fakeDb(answer: unknown[] | Error) {
  const calls: { token: string | null | undefined; text: string; values: unknown }[] = [];
  const withActor: WithActor = async (token, fn) =>
    fn({
      query: async (text, values) => {
        calls.push({ token, text, values });
        if (answer instanceof Error) throw answer;
        return { rows: answer as never[], rowCount: answer.length };
      },
    });
  return { store: createCalendarFeedStore(withActor), calls };
}

const zd401 = Object.assign(new Error("no session"), { code: "ZD401" });

describe("calendar feed port: the caller's link", () => {
  it("reads the state with the session token", async () => {
    const created = new Date("2026-12-11T09:00:00.000Z");
    const { store, calls } = fakeDb([{ createdAt: created }]);
    expect(await store.state("izmisljeni-token")).toEqual({
      status: "ok",
      createdAt: "2026-12-11T09:00:00.000Z",
    });
    expect(calls[0]?.token).toBe("izmisljeni-token");
    expect(calls[0]?.text).toContain("institution.calendar_feed_state()");
  });

  it("answers no link as createdAt null", async () => {
    expect(await fakeDb([]).store.state("t")).toEqual({ status: "ok", createdAt: null });
  });

  it("maps ZD401 to unauthenticated and any other failure or odd row to unavailable", async () => {
    expect(await fakeDb(zd401).store.state("t")).toEqual({ status: "unauthenticated" });
    expect(await fakeDb(zd401).store.rotate("t", HASH)).toEqual({ status: "unauthenticated" });
    expect(await fakeDb(zd401).store.revoke("t")).toEqual({ status: "unauthenticated" });
    expect(await fakeDb(new Error("x")).store.state("t")).toEqual({ status: "unavailable" });
    expect(await fakeDb([{ createdAt: "nije" }]).store.state("t")).toEqual({
      status: "unavailable",
    });
    const two = [{ createdAt: new Date() }, { createdAt: new Date() }];
    expect(await fakeDb(two).store.state("t")).toEqual({ status: "unavailable" });
    expect(await fakeDb([{ revoked: "da" }]).store.revoke("t")).toEqual({ status: "unavailable" });
  });

  it("sends only the hash of the secret as bytea on rotation", async () => {
    const { store, calls } = fakeDb([{ createdAt: new Date("2026-12-11T09:00:00.000Z") }]);
    expect(await store.rotate("t", HASH)).toEqual({
      status: "ok",
      createdAt: "2026-12-11T09:00:00.000Z",
    });
    expect(calls[0]?.text).toContain("$1::bytea");
    expect(calls[0]?.values).toEqual([Buffer.from(HASH)]);
  });

  it("sends the hash and the chosen courses, and maps the refusals of the choice", async () => {
    const courses = ["3b7e2f4a-9c1d-4e8b-a5f6-0d2c4b6a8e91"];
    const { store, calls } = fakeDb([{ createdAt: new Date("2026-12-11T09:00:00.000Z") }]);
    expect(await store.rotateCourses("t", HASH, courses)).toEqual({
      status: "ok",
      createdAt: "2026-12-11T09:00:00.000Z",
    });
    expect(calls[0]?.token).toBe("t");
    expect(calls[0]?.text).toContain("calendar_feed_rotate_courses($1::bytea, $2::uuid[])");
    expect(calls[0]?.values).toEqual([Buffer.from(HASH), courses]);
    const refused = async (code: string) =>
      (
        await fakeDb(Object.assign(new Error("x"), { code })).store.rotateCourses(
          "t",
          HASH,
          courses,
        )
      ).status;
    expect(await refused("ZD401")).toBe("unauthenticated");
    expect(await refused("ZD404")).toBe("not_found");
    expect(await refused("ZD422")).toBe("invalid");
    expect(await refused("40001")).toBe("unavailable");
    expect((await fakeDb([]).store.rotateCourses("t", HASH, courses)).status).toBe("unavailable");
  });

  it("reports whether a revocation removed a link", async () => {
    expect(await fakeDb([{ revoked: true }]).store.revoke("t")).toEqual({
      status: "ok",
      revoked: true,
    });
    expect(await fakeDb([{ revoked: false }]).store.revoke("t")).toEqual({
      status: "ok",
      revoked: false,
    });
  });
});

describe("calendar feed port: the public feed", () => {
  it("reads without any session and checks each event", async () => {
    const { store, calls } = fakeDb([
      { feed: { events: [EVENT, { ...EVENT, courseName: null }] } },
    ]);
    expect(await store.events(HASH)).toEqual({
      status: "ok",
      events: [
        { ...EVENT, dueAt: "2026-12-18T22:59:00.000Z" },
        { ...EVENT, courseName: null, dueAt: "2026-12-18T22:59:00.000Z" },
      ],
    });
    expect(calls[0]?.token).toBeNull();
    expect(calls[0]?.values).toEqual([Buffer.from(HASH)]);
  });

  it("answers an unknown link as not_found and an empty one as no events", async () => {
    expect(await fakeDb([{ feed: null }]).store.events(HASH)).toEqual({ status: "not_found" });
    expect(await fakeDb([{ feed: { events: [] } }]).store.events(HASH)).toEqual({
      status: "ok",
      events: [],
    });
  });

  it("never passes on a feed it cannot vouch for", async () => {
    const odd: unknown[][] = [
      [],
      [{ feed: [] }],
      [{ feed: { events: [], owner: "x" } }],
      [{ feed: { events: [{ ...EVENT, studentName: "Demo Student" }] } }],
      [{ feed: { events: Array.from({ length: 501 }, () => EVENT) } }],
    ];
    for (const rows of odd) {
      expect(await fakeDb(rows).store.events(HASH)).toEqual({ status: "unavailable" });
    }
    expect(await fakeDb(new Error("x")).store.events(HASH)).toEqual({ status: "unavailable" });
  });
});

describe("calendarFeedEventOf", () => {
  it("refuses a row with a missing or extra key or a wrong value", () => {
    expect(calendarFeedEventOf(EVENT)).not.toBeNull();
    const noTitle: Record<string, unknown> = { ...EVENT };
    delete noTitle.title;
    for (const bad of [
      noTitle,
      { ...EVENT, personId: "x" },
      { ...EVENT, assignmentId: "NIJE-UUID" },
      { ...EVENT, title: "" },
      { ...EVENT, courseName: "" },
      { ...EVENT, dueAt: "nije-trenutak" },
      { ...EVENT, dueAt: 5 },
      null,
      [EVENT],
    ]) {
      expect(calendarFeedEventOf(bad)).toBeNull();
    }
  });
});
