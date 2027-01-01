import type { IncomingMessage } from "node:http";

import { Type } from "@sinclair/typebox";
import { describe, expect, it } from "vitest";

import { ROUTES } from "../contracts/index.ts";

import {
  checksStorableBody,
  isRealDate,
  realDates,
  rememberContract,
  storableBody,
  storableText,
} from "./storable-body.ts";

const routeOf = (id: string) => {
  const route = ROUTES.find((one) => one.id === id);
  if (route === undefined) throw new Error(`no route ${id}`);
  return route;
};
const judged = (id: string, text: string): boolean => {
  const request = {} as IncomingMessage;
  rememberContract(request, routeOf(id));
  return storableBody(request, Buffer.from(text));
};

describe("the routes outside the check", () => {
  it("are exactly these: a new one is a decision, not an accident", () => {
    const outside = ROUTES.filter(
      (route) => route.request.body !== undefined && !checksStorableBody(route),
    );
    expect(outside.map(({ id }) => id).sort()).toEqual([
      "auth.backchannel-logout.post",
      "client.context.post",
      "client.error.post",
      "evidence.commit-four.post",
      "evidence.commit-paste.post",
      "evidence.commit.post",
      "evidence.open.post",
      "evidence.replay-authors.post",
      "evidence.replay.post",
      "evidence.team-changes.post",
      "institution.roster-imports.post",
      "institution.teacher-imports.post",
      "live.document.put",
      "lti.initiation.post",
      "lti.launch.post",
      "me.pins.put",
      "student.source-proofs.post",
      "student.work-source-entries.import.post",
      "student.work-source-records.import.post",
      "student.work-sources.import.post",
      "submission.submit-fourth.post",
      "submission.submit-second.post",
      "submission.submit-third.post",
      "submission.submit.post",
    ]);
  });

  it.each(["evidence.commit.post", "live.document.put", "institution.roster-imports.post"])(
    "%s passes any bytes on to its own reader, unchanged",
    (id) => {
      const request = {} as IncomingMessage;
      rememberContract(request, routeOf(id));
      const bytes = Buffer.from('{"x":"\\u0000 \\ud800 2026-02-30"}');
      const before = Buffer.from(bytes);
      expect(storableBody(request, bytes)).toBe(true);
      expect(bytes.equals(before)).toBe(true);
    },
  );
});

describe("a checked body", () => {
  it.each(["lti.scores.post", "institution.courses.post"])("of %s is refused", (id) => {
    expect(judged(id, '{"x":"a"}')).toBe(true);
    expect(judged(id, '{"x":["\\u0000"]}')).toBe(false);
    expect(judged(id, '{"\\udc00":1}')).toBe(false);
  });

  it("passes a whole pair, a written escape and broken JSON (the handler's 400)", () => {
    const id = "institution.courses.post";
    expect(judged(id, '{"x":"\\ud83d\\ude00 😀"}')).toBe(true);
    expect(judged(id, '{"x":"\\\\u0000"}')).toBe(true);
    expect(judged(id, '{"x":"\\u0000')).toBe(true);
  });

  it("is not judged when no router named its route", () => {
    expect(storableBody({} as IncomingMessage, Buffer.from('"\\u0000"'))).toBe(true);
  });
});

it("storableText reads any depth without recursion", () => {
  let deep: unknown = "\u0000";
  for (let i = 0; i < 100_000; i += 1) deep = [deep];
  expect(storableText(deep)).toBe(false);
  expect(storableText({ a: [1, null, true, "š"] })).toBe(true);
});

describe("isRealDate", () => {
  it.each([
    "0001-01-01",
    "2024-02-29",
    "2000-02-29",
    "9999-12-31T23:59:59.999Z",
    "2027-03-04T10:20+14:00",
  ])("takes %s", (text) => expect(isRealDate(text)).toBe(true));
  it.each([
    "0000-01-01",
    "2026-02-29",
    "1900-02-29",
    "2026-04-31",
    "2026-13-01",
    "2026-00-10",
    "2026-01-00",
    "2026-01-01T24:00:00Z",
    "2026-01-01T10:60:00Z",
    "2026-01-01T10:00:00+16:00",
    "10000-01-01",
    "",
  ])("refuses %s", (text) => expect(isRealDate(text)).toBe(false));
});

it("realDates judges only what the schema calls a date", () => {
  const day = Type.String({ pattern: "^\\d{4}-\\d{2}-\\d{2}$" });
  const schema = Type.Object({
    note: Type.String(),
    due: Type.Union([day, Type.Null()]),
    list: Type.Array(Type.Object({ day })),
  });
  const body = (due: unknown, inner = "2026-01-01") => ({
    note: "2026-02-30",
    due,
    list: [{ day: inner }],
  });
  expect(realDates(schema, body(null))).toBe(true);
  expect(realDates(schema, body("2026-02-28"))).toBe(true);
  expect(realDates(schema, body("2026-02-30"))).toBe(false);
  expect(realDates(schema, body(null, "2026-02-30"))).toBe(false);
  expect(realDates(schema, body(7))).toBe(true);
});
