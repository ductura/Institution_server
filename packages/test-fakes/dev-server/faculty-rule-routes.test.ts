// The faculty-rules reads of the dev fake server refuse in the order the real
// server does (server/http/faculty-rules): no session 401, then a query 422,
// and only then who may read (403 for the administrator's route, 404 for the
// student's). Every account is invented.
import { describe, expect, it } from "vitest";

import { FACULTY_RULE_HANDLERS } from "./faculty-rule-routes.ts";
import type { State } from "./state.ts";

const STUDENT = { id: "izmisljeni-student-1", roles: ["student"] };
const TEACHER = { id: "izmisljeni-nastavnik-1", roles: ["teacher"] };
const ADMIN = { id: "izmisljeni-administrator-1", roles: ["institution_admin"] };
const QUERY = { groupId: "demo" };

const call = (id: string, account: unknown, query: Record<string, string>) =>
  (FACULTY_RULE_HANDLERS[id as keyof typeof FACULTY_RULE_HANDLERS] as (input: unknown) => unknown)({
    state: {} as State,
    account,
    query,
    body: undefined,
    now: new Date("2026-12-03T10:00:00.000Z"),
  });

describe("the dev fake faculty-rules reads", () => {
  it("answer a query with invalid_input before they ask who reads", () => {
    expect(call("institution.faculty-rules.student.get", TEACHER, QUERY)).toEqual({
      error: "invalid_input",
    });
    expect(call("institution.faculty-rules.get", STUDENT, QUERY)).toEqual({
      error: "invalid_input",
    });
  });

  it("refuse who may not read without a query, and a missing session first", () => {
    expect(call("institution.faculty-rules.student.get", TEACHER, {})).toEqual({
      error: "not_found",
    });
    expect(call("institution.faculty-rules.get", STUDENT, {})).toEqual({ error: "forbidden" });
    expect(call("institution.faculty-rules.student.get", null, QUERY)).toEqual({
      error: "unauthorized",
    });
  });

  it("let the student and the administrator read their route", () => {
    expect(call("institution.faculty-rules.student.get", STUDENT, {})).toMatchObject({
      status: 200,
    });
    expect(call("institution.faculty-rules.get", ADMIN, {})).toMatchObject({ status: 200 });
  });
});
