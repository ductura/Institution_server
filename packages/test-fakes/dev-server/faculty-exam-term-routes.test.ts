// The faculty exam terms of the dev fake server: add, retry, conflict, an
// invalid day, list order, withdrawal and who may. Every account is invented.
import { describe, expect, it } from "vitest";

import { FACULTY_EXAM_TERM_HANDLERS } from "./faculty-exam-term-routes.ts";
import type { State } from "./state.ts";

const STUDENT = { id: "izmisljeni-student-1", roles: ["student"] };
const ADMIN = { id: "izmisljeni-administrator-1", roles: ["institution_admin"] };
const SOURCE = "https://fakultet.example.invalid/rokovi";
const NOW = new Date("2026-12-03T10:00:00.000Z");

const call = (
  state: State,
  id: string,
  account: unknown,
  input: { body?: unknown; params?: unknown; query?: Record<string, string> } = {},
): { status?: number; body?: { termId?: string; terms?: { name: string }[] }; error?: string } =>
  (
    FACULTY_EXAM_TERM_HANDLERS[id as keyof typeof FACULTY_EXAM_TERM_HANDLERS] as (
      ctx: unknown,
    ) => never
  )({ state, account, query: {}, params: {}, body: undefined, now: NOW, ...input });

const post = (state: State, body: unknown, account: unknown = ADMIN) =>
  call(state, "institution.faculty-exam-terms.post", account, { body });

describe("the dev fake faculty exam terms", () => {
  it("add a term, answer a retry with the same id and refuse another source", () => {
    const state = {} as State;
    const body = { name: "Zimski ispitni rok", startsOn: "2027-02-01", sourceUrl: SOURCE };
    const first = post(state, body);
    expect(first.status).toBe(201);
    expect(post(state, body).body?.termId).toBe(first.body?.termId);
    expect(post(state, { ...body, sourceUrl: `${SOURCE}/drugi` })).toEqual({ error: "conflict" });
  });

  it("refuse a day that does not exist", () => {
    const body = { name: "Zimski ispitni rok", startsOn: "2027-02-30", sourceUrl: SOURCE };
    expect(post({} as State, body)).toEqual({ error: "invalid_input" });
  });

  it("list by day then name, and withdraw once", () => {
    const state = {} as State;
    post(state, { name: "Ljetni ispitni rok", startsOn: "2027-06-15", sourceUrl: SOURCE });
    const winter = post(state, {
      name: "Zimski ispitni rok",
      startsOn: "2027-02-01",
      sourceUrl: SOURCE,
    });
    const list = call(state, "institution.faculty-exam-terms.get", ADMIN);
    expect(list.body?.terms?.map((t) => t.name)).toEqual([
      "Zimski ispitni rok",
      "Ljetni ispitni rok",
    ]);
    const params = { termId: winter.body?.termId };
    expect(call(state, "institution.faculty-exam-terms.delete", ADMIN, { params })).toEqual({
      status: 204,
    });
    expect(call(state, "institution.faculty-exam-terms.delete", ADMIN, { params })).toEqual({
      error: "not_found",
    });
    expect(
      call(state, "institution.faculty-exam-terms.delete", ADMIN, { params: { termId: "x" } }),
    ).toEqual({ error: "not_found" });
  });

  it("refuse an account that is not an administrator, and a query", () => {
    const state = {} as State;
    const body = { name: "Zimski ispitni rok", startsOn: "2027-02-01", sourceUrl: SOURCE };
    expect(post(state, body, STUDENT)).toEqual({ error: "forbidden" });
    expect(call(state, "institution.faculty-exam-terms.get", STUDENT)).toEqual({
      error: "forbidden",
    });
    expect(
      call(state, "institution.faculty-exam-terms.delete", STUDENT, { params: { termId: "x" } }),
    ).toEqual({ error: "forbidden" });
    expect(call(state, "institution.faculty-exam-terms.get", ADMIN, { query: { a: "b" } })).toEqual(
      { error: "invalid_input" },
    );
  });
});
